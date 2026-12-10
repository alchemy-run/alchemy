import * as WorkerdCloudflare from "@alchemy.run/workerd/Cloudflare";
import * as WorkerdHetzner from "@alchemy.run/workerd/Hetzner";
import * as Layer from "effect/Layer";

/** The R2 bucket the pool's nodes share, emptied when the stack is destroyed. */
export const Bucket = WorkerdCloudflare.R2Bucket("HetznerState", { forceDestroy: true });

export const Default = WorkerdHetzner.ServerPool("HetznerPool", { replicas: 2 }).pipe(
  Layer.provide(Bucket),
);
