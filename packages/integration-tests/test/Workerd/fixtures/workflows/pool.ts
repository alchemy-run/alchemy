import * as WorkerdDocker from "@alchemy.run/workerd/Docker";
import * as Layer from "effect/Layer";

/** Two nodes: a run's object lives on one of them, and both serve requests. */
export const Pool = WorkerdDocker.SwarmPool("Workflows", { replicas: 2 }).pipe(
  Layer.provide(WorkerdDocker.VersityBucket("WorkflowsState")),
);
