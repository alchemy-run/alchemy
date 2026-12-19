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

const zonesOf = (
  resources: Record<string, { action: string; resource: { Type: string }; props?: unknown }>,
  type: string,
) =>
  Object.values(resources)
    .filter((node) => node.resource.Type === type)
    .map((node) => (node.props as { zone?: unknown }).zone)
    .sort();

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
      expect(zonesOf(plan.resources as never, "GCP.Compute.Instance")).toEqual(
        [...zones, ...zones].sort(),
      );
      expect(zonesOf(plan.resources as never, "GCP.Compute.Disk")).toEqual(zones);
    }),
  { tags: ["provider:rivet", "provider:gcp", "live"], timeout: 120_000 },
);
