import * as AWS from "@alchemy.run/aws";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import LakeFunctionLive, { LakeFunction, rows } from "./fixtures/lake-function.ts";

const { test } = Test.make({ providers: AWS.providers() });

class NotReady extends Data.TaggedError("NotReady")<{
  readonly status: number;
  readonly body: string;
}> {}

// A fresh function URL, and the role's new policy, take a while to serve.
const json = (request: HttpClientRequest.HttpClientRequest) =>
  HttpClient.execute(request).pipe(
    Effect.flatMap((response) =>
      response.status === 200
        ? response.json
        : Effect.flatMap(response.text, (body) =>
            Effect.fail(new NotReady({ status: response.status, body })),
          ),
    ),
    Effect.retry({
      while: (e) => e._tag === "NotReady",
      schedule: Schedule.spaced("3 seconds"),
      times: 30,
    }),
  );

test.provider(
  "a lake's rows are put into an S3 table",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { functionUrl } = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* LakeFunction;
        }).pipe(Effect.provide(LakeFunctionLive)),
      );
      const url = functionUrl!.replace(/\/+$/, "");

      expect(yield* json(HttpClientRequest.post(`${url}/state`))).toEqual({
        written: rows.length,
      });

      // The channel holds the rows until S3 Tables commits them to the table.
      const channel = yield* json(HttpClientRequest.get(`${url}/channel`)).pipe(
        Effect.map((body) => body as { readonly state: string; readonly buffered: number }),
        Effect.repeat({
          schedule: Schedule.spaced("5 seconds"),
          until: (found) => found.buffered === 0,
          times: 30,
        }),
      );
      expect(channel).toEqual({ state: "active", buffered: 0 });

      yield* stack.destroy();
    }),
  {
    tags: ["provider:aws", "provider:aws:lambda", "provider:aws:s3tables", "live"],
    timeout: 420_000,
  },
);
