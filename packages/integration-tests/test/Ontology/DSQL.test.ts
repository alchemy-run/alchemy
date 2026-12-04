import * as AWS from "@alchemy.run/aws";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import DsqlFunctionLive, { DsqlFunction } from "./fixtures/dsql-function.ts";
import { failuresOf } from "./relational.ts";

const { test } = Test.make({ providers: AWS.providers() });

test.provider(
  "Aurora DSQL answers every store case as the in-memory store does",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { functionUrl } = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* DsqlFunction;
        }).pipe(Effect.provide(DsqlFunctionLive)),
      );
      expect(yield* failuresOf(functionUrl!.replace(/\/+$/, ""), "/case")).toEqual([]);
      yield* stack.destroy();
    }),
  {
    tags: ["provider:aws", "provider:aws:dsql", "provider:aws:lambda", "live"],
    timeout: 900_000,
  },
);
