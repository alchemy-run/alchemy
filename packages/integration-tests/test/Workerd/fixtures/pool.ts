import * as WorkerdDocker from "@alchemy.run/workerd/Docker";

/** Two nodes on the local swarm, with a RustFS store of the pool's own as the cluster's bucket. */
export const Default = WorkerdDocker.SwarmPool("Default", { replicas: 2 });
