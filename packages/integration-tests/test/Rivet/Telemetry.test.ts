import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Docker from "@alchemy.run/docker";
import * as Rivet from "@alchemy.run/rivet";
import * as RivetNode from "@alchemy.run/rivet/Node";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { ensureDockerSwarm } from "../Docker/Runtime.ts";
import { OtelCollector, waitForWorkSpan, withCollectorUrl } from "../Utils/Telemetry.ts";
import { deployed } from "./fixtures/deployed.ts";
import { Cluster } from "./fixtures/telemetry/cluster.ts";
import TracedObject from "./fixtures/telemetry/traced-object.ts";

const testOptions = {
  providers: Layer.mergeAll(Docker.providers(), Rivet.providers(), Cloudflare.providers()),
};
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "RivetTelemetry", import.meta.url);

let collectorUrl = "";
let connection: Required<RivetNode.NodeConnection>;

// A class on a node Alchemy built exports its spans through the Telemetry
// Layer it registered, as a Worker's Durable Object does.
describe.skipIf(!!process.env.FAST)(
  "Rivet node telemetry",
  { tags: ["provider:rivet", "provider:rivet:durable-object", "provider:cloudflare", "live"] },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* ensureDockerSwarm;
        if (!process.env.NO_DESTROY) yield* sharedStack.destroy();
        // The class binds the collector's URL at deploy, so it deploys first.
        const collector = yield* sharedStack.deploy(OtelCollector());
        collectorUrl = collector.url!;
        const out = (yield* sharedStack
          .deploy(
            Effect.gen(function* () {
              yield* OtelCollector();
              yield* TracedObject;
              const cluster = yield* Rivet.Cluster;
              return {
                endpoint: cluster.endpoint,
                token: cluster.token,
                namespace: cluster.namespace,
              };
            }).pipe(Effect.provide(Cluster)),
          )
          .pipe(withCollectorUrl(collectorUrl))) as {
          endpoint: string;
          token: Redacted.Redacted<string>;
          namespace: string;
        };
        const [pool] = yield* deployed(sharedStack, "Rivet.Pool");
        connection = { ...out, pool: pool!.attr.name as string };
      }),
      { timeout: 600_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(sharedStack.destroy(), { timeout: 300_000 });

    test(
      "a call's span reaches the collector the class's Telemetry Layer names",
      Effect.gen(function* () {
        const objects = yield* RivetNode.connect(TracedObject, connection);
        // The class's methods ask for the RuntimeContext of an Alchemy
        // runtime, which a gateway call never reads.
        const work = objects.getByName("telemetry").work("rivet") as unknown as Effect.Effect<
          string,
          unknown
        >;
        // The nodes take a while to join the pool.
        expect(
          yield* work.pipe(Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 36 })),
        ).toBe("did work rivet");
        const traces = yield* waitForWorkSpan(collectorUrl, "rivet");
        expect(traces).toContain("rivet-node-e2e");
      }),
      { timeout: 300_000 },
    );
  },
);
