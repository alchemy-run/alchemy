import * as WorkerdGCP from "@alchemy.run/workerd/GCP";
import * as Layer from "effect/Layer";

/** The Cloud Storage bucket the pool's VMs share, emptied when the stack is destroyed. */
export const Bucket = WorkerdGCP.GcsBucket("GcpState", { forceDestroy: true });

/** Two Compute Engine VMs. */
export const Default = WorkerdGCP.ComputeEnginePool("GcpPool", { replicas: 2 }).pipe(
  Layer.provide(Bucket),
);
