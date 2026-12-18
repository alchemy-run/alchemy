import * as WorkerdCloudflare from "@alchemy.run/workerd/Cloudflare";
import * as WorkerdRailway from "@alchemy.run/workerd/Railway";
import * as Layer from "effect/Layer";

/** The R2 bucket the pool's replicas share, emptied when the stack is destroyed. */
export const Bucket = WorkerdCloudflare.R2Bucket("RailwayState", { forceDestroy: true });

/** Two replicas of a Railway Service. */
export const Default = WorkerdRailway.ServicePool("RailwayPool", { replicas: 2 }).pipe(
  Layer.provide(Bucket),
);
