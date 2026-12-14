import * as WorkerdCloudflare from "@alchemy.run/workerd/Cloudflare";
import * as WorkerdDocker from "@alchemy.run/workerd/Docker";
import * as Layer from "effect/Layer";

/** An R2 bucket: one the deploy can publish a Worker to, with its keys. */
export const Bucket = WorkerdCloudflare.R2Bucket("DeploymentState", { forceDestroy: true });

/** Two nodes on the local swarm. */
export const Pool = WorkerdDocker.SwarmPool("DeploymentPool", { replicas: 2 }).pipe(
  Layer.provide(Bucket),
);
