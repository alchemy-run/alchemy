import * as GCP from "@alchemy.run/gcp";
import * as Rivet from "@alchemy.run/rivet";
import * as RivetGCP from "@alchemy.run/rivet/GCP";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

// europe-west1 has no `-a` zone: its zones are `-b`, `-c` and `-d`.
const { test } = Test.make({
  providers: Layer.mergeAll(
    GCP.providers().pipe(Layer.provideMerge(GCP.region("europe-west1"))),
    Rivet.providers(),
  ),
});

type Planned = Record<string, { resource: { Type: string }; props?: unknown }>;

/** One prop of every planned resource of a type. */
const propOf = (resources: Planned, type: string, prop: string) =>
  Object.values(resources)
    .filter((node) => node.resource.Type === type)
    .map((node) => (node.props as Record<string, unknown>)[prop]);

const zonesOf = (resources: Planned, type: string) =>
  (propOf(resources, type, "zone") as string[]).sort();

// Planning only: nothing is created.
test.provider(
  "the control plane and a pool default to the zones GCP lists for the region",
  (stack) =>
    Effect.gen(function* () {
      const cluster = RivetGCP.ComputeEngineControlPlane("Rivet");
      const pool = RivetGCP.ComputeEnginePool("Default", { replicas: 3 }).pipe(
        Layer.provide(cluster),
      );
      const plan = yield* stack.plan(Effect.void.pipe(Effect.provide(Layer.merge(cluster, pool))));
      const zones = ["europe-west1-b", "europe-west1-c", "europe-west1-d"];
      expect(zonesOf(plan.resources as Planned, "GCP.Compute.Instance")).toEqual(
        [...zones, ...zones].sort(),
      );
      expect(zonesOf(plan.resources as Planned, "GCP.Compute.Disk")).toEqual(zones);
    }),
  { tags: ["provider:rivet", "provider:gcp", "live"], timeout: 120_000 },
);

test.provider(
  "the control plane and every pool keep their secrets where secretReplication says",
  (stack) =>
    Effect.gen(function* () {
      const secretReplication = { userManaged: { replicas: [{ location: "europe-west1" }] } };
      const cluster = RivetGCP.ComputeEngineControlPlane("Rivet", { secretReplication });
      const pools = Layer.mergeAll(
        RivetGCP.ComputeEnginePool("Compute", { secretReplication }),
        RivetGCP.CloudRunPool("CloudRun", { secretReplication }),
        RivetGCP.ServicesPool("Services", { secretReplication }),
      ).pipe(Layer.provide(cluster));
      const plan = yield* stack.plan(Effect.void.pipe(Effect.provide(Layer.merge(cluster, pools))));
      const replications = propOf(
        plan.resources as Planned,
        "GCP.SecretManager.Secret",
        "replication",
      );
      // The admin token, each pool's copy of it, and the two pools' secret env.
      expect(replications).toHaveLength(6);
      for (const replication of replications) expect(replication).toEqual(secretReplication);
    }),
  { tags: ["provider:rivet", "provider:gcp", "live"], timeout: 120_000 },
);
