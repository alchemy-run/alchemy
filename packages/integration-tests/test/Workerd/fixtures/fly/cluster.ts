import * as WorkerdCloudflare from "@alchemy.run/workerd/Cloudflare";
import * as WorkerdFly from "@alchemy.run/workerd/Fly";
import * as Layer from "effect/Layer";

/** The R2 bucket the pool's Machines share, emptied when the stack is destroyed. */
export const Bucket = WorkerdCloudflare.R2Bucket("FlyState", { forceDestroy: true });

/** Two Fly Machines. */
export const Default = WorkerdFly.MachinePool("FlyPool", { replicas: 2 }).pipe(
  Layer.provide(Bucket),
);
