import * as AWS from "@alchemy.run/aws";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as customerProfiles from "@distilled.cloud/aws/customer-profiles";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import IntentsTestFunctionLive, { IntentsTestFunction } from "./handler";

const testOptions = { providers: AWS.providers() };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "CustomerProfilesBindings");

// Lambda function URL cold-start (DNS, IAM propagation, init) can take well
// over 60s on a fresh deploy.
const readinessPolicy = Schedule.max([Schedule.fixed("2 seconds"), Schedule.recurs(75)]);

let baseUrl: string;
let domainName: string;

class TransientUpstream extends Data.TaggedError("TransientUpstream")<{
  readonly status: number;
  readonly body: string;
}> {}

// The fixture surfaces IAM propagation on its freshly attached policy as a
// 500 (the handler's `Effect.orDie`). Retry only 5xx.
const send = (request: HttpClientRequest.HttpClientRequest) =>
  HttpClient.execute(request).pipe(
    Effect.flatMap((response) =>
      response.status >= 500
        ? response.text.pipe(
            Effect.flatMap((body) =>
              Effect.fail(new TransientUpstream({ status: response.status, body })),
            ),
          )
        : Effect.succeed(response),
    ),
    Effect.retry({
      while: (e) => e._tag === "TransientUpstream",
      schedule: Schedule.max([Schedule.exponential("500 millis"), Schedule.recurs(6)]),
    }),
  );

const getJson = (path: string) =>
  send(HttpClientRequest.get(`${baseUrl}${path}`)).pipe(Effect.flatMap((r) => r.json));

describe.sequential(
  "CustomerProfiles Bindings",
  { tags: ["provider:aws", "provider:aws:lambda", "provider:aws:customerprofiles", "live"] },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* Effect.logInfo("CustomerProfiles bindings setup: destroying previous resources");
        yield* sharedStack.destroy();

        yield* Effect.logInfo("CustomerProfiles bindings setup: deploying fixture");
        const attrs = yield* sharedStack.deploy(
          Effect.gen(function* () {
            return yield* IntentsTestFunction;
          }).pipe(Effect.provide(IntentsTestFunctionLive)),
        );

        expect(attrs.functionUrl).toBeTruthy();
        baseUrl = attrs.functionUrl!.replace(/\/+$/, "");

        const readinessUrl = `${baseUrl}/bindings`;
        yield* Effect.logInfo(
          `CustomerProfiles bindings setup: probing readiness at ${readinessUrl}`,
        );
        const ready = yield* HttpClient.get(readinessUrl).pipe(
          Effect.flatMap((response) =>
            response.status === 200
              ? response.json
              : Effect.fail(new Error(`Function not ready: ${response.status}`)),
          ),
          Effect.tapError((error) =>
            Effect.logWarning(
              `CustomerProfiles bindings setup: fixture not ready yet (${String(error)})`,
            ),
          ),
          Effect.retry({ schedule: readinessPolicy }),
        );
        domainName = (ready as { domainName: string }).domainName;
      }),
      { timeout: 240_000 },
    );

    afterAll(sharedStack.destroy(), { timeout: 240_000 });

    describe("binding registration", () => {
      test.provider("the capabilities initialize in the runtime", (_stack) =>
        Effect.gen(function* () {
          const response = (yield* getJson("/bindings")) as { bound: string[] };
          expect(response.bound).toEqual(["batchGetIntentForProfile", "listIntentTypes"]);
        }),
      );
    });

    describe("ListIntentTypes", () => {
      test.provider("lists the intent types of the DEFAULT intent domain", (_stack) =>
        Effect.gen(function* () {
          const response = (yield* getJson("/intent-types")) as {
            groups: { intentDomain: string; types: string[] }[];
          };
          // Compare against the same list read directly.
          const direct = yield* customerProfiles.listIntentTypes({ IntentDomain: "DEFAULT" });
          expect(response.groups).toEqual(
            direct.Items.map((group) => ({
              intentDomain: group.IntentDomain,
              types: group.Types.map((type) => type.IntentType),
            })),
          );
          expect(response.groups[0]?.types).toContain("PRICE_SENSITIVITY");
        }),
      );
    });

    describe("BatchGetIntentForProfile", () => {
      test.provider("reports an intent the definition doesn't enable", (_stack) =>
        Effect.gen(function* () {
          // A profile in the fixture's domain with no clickstream activity.
          const { ProfileId } = yield* customerProfiles.createProfile({
            DomainName: domainName,
            FirstName: Redacted.make("Intent"),
            LastName: Redacted.make("Probe"),
          });

          const response = (yield* getJson(`/intents?profileId=${ProfileId}`)) as {
            intents: string[];
            errors: { intentType: string; code: string }[];
          };
          // LAST_SEARCH_INTENT is not in the fixture's definition.
          expect(response.errors).toContainEqual({
            intentType: "LAST_SEARCH_INTENT",
            code: "INTENT_NOT_ENABLED",
          });
          // PRICE_SENSITIVITY is enabled, and the profile has no activity to
          // generate it from.
          expect(response.intents).toEqual([]);
          expect(response.errors).toContainEqual({
            intentType: "PRICE_SENSITIVITY",
            code: "INSUFFICIENT_DATA",
          });
        }),
      );

      test.provider("a search key that matches no profile is a typed not-found", (_stack) =>
        Effect.gen(function* () {
          const response = (yield* getJson(
            "/intents?profileId=00000000000000000000000000000000",
          )) as { notFound: string };
          expect(response.notFound).toContain("was not found");
        }),
      );
    });
  },
);
