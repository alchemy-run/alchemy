import * as WorkerdDocker from "@alchemy.run/workerd/Docker";
import * as Layer from "effect/Layer";

/** A RustFS store on the local swarm: the bucket the pool's nodes share. */
export const Bucket = WorkerdDocker.RustfsBucket("DefaultState");

/** Two nodes on the local swarm. */
export const Default = WorkerdDocker.SwarmPool("Default", { replicas: 2 }).pipe(
  Layer.provide(Bucket),
);
