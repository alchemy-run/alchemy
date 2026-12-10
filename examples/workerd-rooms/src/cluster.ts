import * as WorkerdDocker from "@alchemy.run/workerd/Docker";
import * as Layer from "effect/Layer";

// The bucket the pool's instances share: a store on the local Docker swarm.
export const Bucket = WorkerdDocker.VersityBucket("State");

// Three workerd instances on the swarm. They form a cluster through the bucket.
export const Default = WorkerdDocker.SwarmPool("Default", { replicas: 3 }).pipe(
  Layer.provide(Bucket),
);
