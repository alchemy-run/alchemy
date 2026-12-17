import * as AWS from "@alchemy.run/aws";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import RedshiftClusterFunctionLive, {
  RedshiftClusterFunction,
} from "./fixtures/redshift-cluster-function.ts";
import RedshiftFunctionLive, { RedshiftFunction } from "./fixtures/redshift-function.ts";

const { test } = Test.make({ providers: AWS.providers() });

class NotReady extends Data.TaggedError("NotReady")<{ readonly message: string }> {}

// A fresh function URL, and the role's new policy, take a while to serve.
const json = (url: string) =>
  HttpClient.execute(HttpClientRequest.get(url)).pipe(
    Effect.flatMap((response) =>
      response.status === 200
        ? response.json
        : Effect.flatMap(response.text, (body) =>
            Effect.fail(new NotReady({ message: `${response.status}: ${body}` })),
          ),
    ),
    Effect.retry({
      while: (e) => e._tag === "NotReady",
      schedule: Schedule.spaced("5 seconds"),
      times: 6,
    }),
  );

/** Run every case a deployed function serves, and check what Redshift cannot answer. */
const check = Effect.fn(function* (functionUrl: string | undefined) {
  const url = functionUrl!.replace(/\/+$/, "");

  const { cases } = (yield* json(url)) as { readonly cases: number };
  const failed: Array<string> = [];
  for (let n = 0; n < cases; n++) {
    const outcome = (yield* json(`${url}/case/${n}`)) as {
      readonly name: string;
      readonly failed?: string;
    };
    if (outcome.failed !== undefined) failed.push(`${outcome.name}: ${outcome.failed}`);
  }
  const events = (yield* json(`${url}/events`)) as { readonly failed?: string };
  expect(events.failed).toBeUndefined();

  // Two reads Redshift has no way to answer, and says so: a recursive query
  // only goes at the top of a statement, and `only` over a property derived
  // from a chain reads its outer row through a union.
  yield* Effect.logInfo(`Redshift refused:\n${failed.join("\n")}`);
  expect(failed.map((failure) => failure.split(":")[0]).sort()).toEqual([
    "asks about every value of a property derived from a chain",
    "symmetric and transitive properties imply their pairs",
  ]);
  expect(failed.join("\n")).toContain(
    "the transitive property DuplicateOf, which Redshift cannot close",
  );
  expect(failed.join("\n")).toContain("correlated subquery pattern is not supported");
});

// A workgroup takes minutes to make, and bills while its statements run.
test.provider.skipIf(!!process.env.FAST)(
  "Redshift answers the store cases as the in-memory store does",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { functionUrl } = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* RedshiftFunction;
        }).pipe(Effect.provide(RedshiftFunctionLive)),
      );
      yield* check(functionUrl);

      yield* stack.destroy();
    }),
  {
    tags: [
      "provider:aws",
      "provider:aws:lambda",
      "provider:aws:redshiftdata",
      "provider:aws:redshiftserverless",
      "live",
    ],
    timeout: 1_800_000,
  },
);

// A cluster takes minutes to make, and bills by the hour while it stands.
test.provider.skipIf(!!process.env.FAST)(
  "a provisioned Redshift cluster answers the store cases as the in-memory store does",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { functionUrl } = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* RedshiftClusterFunction;
        }).pipe(Effect.provide(RedshiftClusterFunctionLive)),
      );
      yield* check(functionUrl);

      yield* stack.destroy();
    }),
  {
    tags: [
      "provider:aws",
      "provider:aws:lambda",
      "provider:aws:redshift",
      "provider:aws:redshiftdata",
      "live",
    ],
    timeout: 2_400_000,
  },
);
