import * as WorkerdDocker from "@alchemy.run/workerd/Docker";
import * as Layer from "effect/Layer";

/** Two nodes, so the migrations run on a cluster and not on one process. */
export const Pool = WorkerdDocker.SwarmPool("CatalogPool", { replicas: 2 }).pipe(
  Layer.provide(WorkerdDocker.VersityBucket("CatalogPoolState")),
);
