import * as Docker from "@alchemy.run/docker";
import { describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Workerd from "@alchemy.run/workerd";
import * as WorkerdDocker from "@alchemy.run/workerd/Docker";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { ensureDockerSwarm } from "../Docker/Runtime.ts";
import { conformance } from "../Workflows/conformance/conformance.ts";
import WorkflowWorker from "./fixtures/workflows/worker.ts";

class NotReady extends Data.TaggedError("NotReady")<{ readonly message: string }> {}

const testOptions = { providers: Layer.mergeAll(Docker.providers(), Workerd.providers()) };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const stack = Core.scratchStack(testOptions, "WorkerdWorkflows", import.meta.url);

// Two nodes: a run's object can be on either, and both start and read runs.
const Pool = WorkerdDocker.SwarmPool("Workflows", { replicas: 2 });

let baseUrl = "";

// Effect workflows on the Durable Object engine, on a workerd cluster of
// two nodes on the local swarm.
describe.skipIf(!!process.env.FAST)("Workflows on workerd's Durable Object engine", () => {
  beforeAll(
    Effect.gen(function* () {
      yield* ensureDockerSwarm;
      if (!process.env.NO_DESTROY) yield* stack.destroy();
      const outputs = yield* stack.deploy(
        Effect.gen(function* () {
          const worker = yield* WorkflowWorker;
          return { url: worker.url };
        }).pipe(Effect.provide(Pool)),
      );
      baseUrl = outputs.url;
      // The nodes join the cluster, and the swarm starts routing to them.
      yield* Effect.gen(function* () {
        const response = yield* HttpClient.get(`${baseUrl}/ready`);
        if (response.status !== 200) {
          return yield* new NotReady({ message: `/ready answered ${response.status}` });
        }
      }).pipe(Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 60 }));
    }),
    { timeout: 600_000 },
  );

  afterAll.skipIf(!!process.env.NO_DESTROY)(stack.destroy(), { timeout: 300_000 });

  conformance({
    test: test as never,
    url: Effect.sync(() => baseUrl),
    napsWithinMillis: 20_000,
    // The engine retries a run with its alarm backoff: 5 then 10 seconds,
    // then the one-second sleep.
    recoveryWithinMillis: 30_000,
    tags: ["provider:workerd", "provider:docker", "local"],
    timeout: 90_000,
    unsupported: {},
  });
});
