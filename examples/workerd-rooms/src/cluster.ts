import * as WorkerdDocker from "@alchemy.run/workerd/Docker";

// Three workerd nodes on the local Docker swarm. They form a cluster
// through a bucket the pool runs for itself, also on the swarm.
export const Default = WorkerdDocker.SwarmPool("Default", { replicas: 3 });
