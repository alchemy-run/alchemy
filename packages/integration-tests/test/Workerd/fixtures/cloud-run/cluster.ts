import * as WorkerdGCP from "@alchemy.run/workerd/GCP";
import * as Layer from "effect/Layer";

/** The Cloud Storage bucket the pool's instances share, emptied when the stack is destroyed. */
export const Bucket = WorkerdGCP.GcsBucket("CloudRunState", { forceDestroy: true });

/** Two instances of a Cloud Run worker pool. */
export const Default = WorkerdGCP.CloudRunPool("CloudRunPool", { replicas: 2 }).pipe(
  Layer.provide(Bucket),
);
