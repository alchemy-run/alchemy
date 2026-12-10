/** The pool every fixture entity runs in: Durable Objects on two workerd nodes. */
import * as ClusterWorkerd from "@alchemy.run/effect-cluster/Workerd";
import * as WorkerdDocker from "@alchemy.run/workerd/Docker";
import * as Layer from "effect/Layer";

/** A Versity S3 Gateway on the local swarm: the bucket the nodes share. */
export const Bucket = WorkerdDocker.VersityBucket("ClusterState");

/** Two workerd nodes on the local swarm. */
export const Nodes = WorkerdDocker.SwarmPool("ClusterNodes", { replicas: 2 }).pipe(
  Layer.provide(Bucket),
);

export const Default = ClusterWorkerd.DurableObjectPool("Default").pipe(Layer.provide(Nodes));
