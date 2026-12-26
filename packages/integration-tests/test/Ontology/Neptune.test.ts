import * as AWS from "@alchemy.run/aws";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import GraphFunctionLive, { GraphFunction } from "./fixtures/graph-function.ts";
import NeptuneClusterFunctionLive, {
  NeptuneClusterFunction,
} from "./fixtures/neptune-cluster-function.ts";
import { failuresOf } from "./relational.ts";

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

// A Neptune Analytics graph takes about ten minutes to provision and is
// billed while it exists, so the case is skipped under `--fast`.
test.provider.skipIf(!!process.env.FAST)(
  "an ontology's facts are a graph in Neptune",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { functionUrl } = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* GraphFunction;
        }).pipe(Effect.provide(GraphFunctionLive)),
      );
      const url = functionUrl!.replace(/\/+$/, "");

      expect(yield* json(HttpClientRequest.post(`${url}/state`))).toEqual({ stated: true });

      // The store answers over the graph: a functional property kept one value.
      expect(yield* json(HttpClientRequest.get(`${url}/overdrawn`))).toEqual({
        overdrawn: ["a-2"],
        heldBy: ["sam"],
        violations: [],
      });

      // And the graph answers openCypher that knows nothing of the ontology.
      expect(yield* json(HttpClientRequest.get(`${url}/traverse`))).toEqual({
        overdrawn: [{ id: "a-2" }],
        savings: [{ id: "a-1" }],
      });

      yield* stack.destroy();
    }),
  {
    tags: ["provider:aws", "provider:aws:lambda", "provider:aws:neptunegraph", "live"],
    timeout: 1_500_000,
  },
);

// A cluster and its instance take up to half an hour to make, and bill by
// the hour while they stand.
test.provider.skipIf(!!process.env.FAST)(
  "a Neptune cluster answers every store case as the in-memory store does",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { functionUrl } = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* NeptuneClusterFunction;
        }).pipe(Effect.provide(NeptuneClusterFunctionLive)),
      );
      expect(yield* failuresOf(functionUrl!.replace(/\/+$/, ""), "/case")).toEqual([]);
      yield* stack.destroy();
    }),
  {
    tags: ["provider:aws", "provider:aws:lambda", "provider:aws:neptune", "live"],
    timeout: 3_600_000,
  },
);
