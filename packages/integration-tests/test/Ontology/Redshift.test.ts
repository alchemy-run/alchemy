import * as AWS from "@alchemy.run/aws";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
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
      // Redshift takes a recursive query only at the top of a statement.
      expect(failed).toHaveLength(1);
      expect(failed[0]).toContain(
        "the transitive property DuplicateOf, which Redshift cannot close",
      );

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
