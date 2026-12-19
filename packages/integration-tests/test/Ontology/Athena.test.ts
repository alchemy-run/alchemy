import * as AWS from "@alchemy.run/aws";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import AthenaFunctionLive, { AthenaFunction } from "./fixtures/athena-function.ts";

const { test } = Test.make({ providers: AWS.providers() });

class NotReady extends Data.TaggedError("NotReady")<{
  readonly status: number;
  readonly body: string;
  readonly message: string;
}> {}

// A fresh function URL, and the role's new policy, take a while to serve.
// Athena runs each statement as the role, so a policy not yet in force fails the request.
const json = (request: HttpClientRequest.HttpClientRequest) =>
  HttpClient.execute(request).pipe(
    Effect.flatMap((response) =>
      response.status === 200
        ? response.json
        : Effect.flatMap(response.text, (body) =>
            Effect.fail(
              new NotReady({
                status: response.status,
                body,
                message: `${response.status}: ${body}`,
              }),
            ),
          ),
    ),
    Effect.retry({
      while: (e) => e._tag === "NotReady",
      schedule: Schedule.spaced("5 seconds"),
      times: 12,
    }),
  );

test.provider(
  "Athena answers an ontology's reads over a lake in an S3 table",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { functionUrl } = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* AthenaFunction;
        }).pipe(Effect.provide(AthenaFunctionLive)),
      );
      const url = functionUrl!.replace(/\/+$/, "");

      expect(yield* json(HttpClientRequest.post(`${url}/state`))).toEqual({ stated: 3 });
      expect(yield* json(HttpClientRequest.get(`${url}/overdrawn`))).toEqual({
        overdrawn: ["a-1"],
        balance: [-20],
      });

      yield* stack.destroy();
    }),
  {
    tags: [
      "provider:aws",
      "provider:aws:lambda",
      "provider:aws:athena",
      "provider:aws:s3tables",
      "live",
    ],
    timeout: 600_000,
  },
);
