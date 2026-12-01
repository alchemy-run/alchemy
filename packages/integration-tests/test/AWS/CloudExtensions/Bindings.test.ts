import * as AWS from "@alchemy.run/aws";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as lambda from "@distilled.cloud/aws/lambda";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import CloudExtensionsTestFunctionLive, {
  CloudExtensionsTestFunction,
  SETTINGS,
} from "./fixtures/handler";

const testOptions = { providers: AWS.providers() };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "CloudExtensionsBindings");

let baseUrl: string;
let functionName: string;

class TransientUpstream extends Data.TaggedError("TransientUpstream")<{
  readonly status: number;
  readonly body: string;
}> {}

// A fresh function role's grants propagate eventually, and the runtime
// answers 503 while it loads its profile and the extension. Retry 5xx only.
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
    Effect.tapErrorTag("TransientUpstream", (error) =>
      Effect.logWarning(`retrying: ${error.body.slice(0, 600)}`),
    ),
    Effect.retry({
      while: (e) => e._tag === "TransientUpstream",
      schedule: Schedule.max([Schedule.spaced("5 seconds"), Schedule.recurs(14)]),
    }),
  );

describe(
  "CloudExtensions Bindings",
  { tags: ["provider:aws", "provider:aws:cloudextensions", "provider:aws:lambda", "live"] },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* sharedStack.destroy();

        const deployed = yield* sharedStack.deploy(
          Effect.gen(function* () {
            return yield* CloudExtensionsTestFunction;
          }).pipe(Effect.provide(CloudExtensionsTestFunctionLive)),
        );

        expect(deployed.functionUrl).toBeTruthy();
        baseUrl = deployed.functionUrl!.replace(/\/+$/, "");
        functionName = deployed.functionName;

        // Readiness probe — fresh function URLs take seconds to serve 200s.
        yield* HttpClient.get(`${baseUrl}/ping`).pipe(
          Effect.flatMap((response) =>
            response.status === 200
              ? Effect.succeed(response)
              : Effect.fail(new Error(`Function not ready: ${response.status}`)),
          ),
          Effect.retry({
            schedule: Schedule.max([Schedule.fixed("2 seconds"), Schedule.recurs(45)]),
          }),
        );
      }),
      { timeout: 360_000 },
    );
    afterAll(sharedStack.destroy(), { timeout: 300_000 });

    test.provider(
      "the function runs the runtime layer and names its profile",
      () =>
        Effect.gen(function* () {
          const fn = yield* lambda.getFunctionConfiguration({ FunctionName: functionName });
          expect(fn.Layers?.map((layer) => layer.Arn)).toEqual([
            expect.stringMatching(/:layer:CloudExtensions-x86_64:\d+$/),
          ]);
          expect(fn.Environment?.Variables?.AWS_CLOUDEXTENSIONS_PROFILE).toBeTruthy();
        }),
      { timeout: 60_000 },
    );

    describe("GetConfiguration", () => {
      test.provider(
        "the Lambda reads its deployed configuration from the extension",
        () =>
          Effect.gen(function* () {
            const body = yield* send(HttpClientRequest.get(`${baseUrl}/config`)).pipe(
              Effect.flatMap((response) => response.json),
              Effect.map(
                (json) => json as { content?: string; contentType?: string; revision?: string },
              ),
            );
            expect(body.contentType).toContain("application/json");
            expect(JSON.parse(body.content!)).toEqual(SETTINGS);
            expect(body.revision).toBeTruthy();
          }),
        { timeout: 180_000 },
      );
    });

    describe("GetFlag", () => {
      test.provider(
        "the Lambda reads an evaluated feature flag from the extension",
        () =>
          Effect.gen(function* () {
            const body = yield* send(HttpClientRequest.get(`${baseUrl}/flag?name=banner`)).pipe(
              Effect.flatMap((response) => response.json),
              Effect.map(
                (json) =>
                  json as {
                    enabled?: boolean;
                    attributes?: Record<string, { string?: string }>;
                  },
              ),
            );
            expect(body.enabled).toBe(true);
            expect(body.attributes?.message?.string).toBe("Welcome to the demo");
          }),
        { timeout: 180_000 },
      );
    });
  },
);
