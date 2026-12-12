import * as Docker from "@alchemy.run/docker";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Workerd from "@alchemy.run/workerd";
import * as WorkerdDocker from "@alchemy.run/workerd/Docker";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ensureDockerSwarm } from "../Docker/Runtime.ts";
import { conformance, rebuild, waitForReady } from "../Domain/conformance/conformance.ts";
import { lag } from "../Domain/conformance/lag.ts";
import { latency } from "../Domain/conformance/latency.ts";
import { throughput } from "../Domain/conformance/throughput.ts";
import DomainWorkerV1 from "./fixtures/domain/worker-v1.ts";
import DomainWorker from "./fixtures/domain/worker.ts";

const testOptions = { providers: Layer.mergeAll(Docker.providers(), Workerd.providers()) };
const { test, beforeAll, afterAll } = Test.make(testOptions);
// File-backed scratch state: the leading `destroy()` drains whatever a
// previous (interrupted or NO_DESTROY) run left behind.
const stack = Core.scratchStack(testOptions, "WorkerdDomain", import.meta.url);

let url = "";
const workerUrl = Effect.sync(() => url);

/** Deploy the Worker over the model at `version`, and wait until it serves. */
const deploy = (version: 0 | 1) =>
  stack
    .deploy(
      Effect.gen(function* () {
        const worker = yield* version === 0 ? DomainWorker : DomainWorkerV1;
        return { url: worker.url, name: worker.workerName };
      }),
    )
    .pipe(
      Effect.tap((outputs) =>
        Effect.suspend(() => {
          url = outputs.url;
          return waitForReady(url);
        }),
      ),
      Effect.map((outputs) => outputs.name),
    );

// The Domain conformance suite, with the model on the Durable Objects of a
// workerd cluster of two nodes on the local swarm.
describe.skipIf(!!process.env.FAST)(
  "Domain on workerd",
  { tags: ["provider:workerd", "provider:workerd:domain", "local"] },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* ensureDockerSwarm;
        if (!process.env.NO_DESTROY) yield* stack.destroy();
        expect(yield* deploy(0)).toBeTruthy();
      }),
      { timeout: 400_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(stack.destroy(), { timeout: 300_000 });

    conformance({ test, url: workerUrl, kind: "local" });
    latency({ kind: "local", test, label: "workerd (local Docker)", url: workerUrl });
    throughput({ kind: "local", test, label: "workerd (local Docker)", url: workerUrl });
    lag({ kind: "local", test, label: "workerd (local Docker)", url: workerUrl });

    // After the cases that read the model as deployed: it redeploys the Worker.
    rebuild({
      test,
      url: workerUrl,
      kind: "local",
      deploy: (v) => Effect.asVoid(deploy(v)),
    });
  },
);
