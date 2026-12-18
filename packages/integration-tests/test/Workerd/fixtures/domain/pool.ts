import * as WorkerdDocker from "@alchemy.run/workerd/Docker";
import * as Layer from "effect/Layer";

/** Two nodes: each of the model's objects runs on one of them, and both serve the Api. */
export const Pool = WorkerdDocker.SwarmPool("Domain", { replicas: 2 }).pipe(
  Layer.provide(WorkerdDocker.VersityBucket("DomainState")),
);
