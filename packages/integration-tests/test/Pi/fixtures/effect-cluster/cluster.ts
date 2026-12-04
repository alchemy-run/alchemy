/** The database and the two-runner pool the Pi suite runs on. */
import * as ClusterDocker from "@alchemy.run/effect-cluster/Docker";
import * as Layer from "effect/Layer";

export const PiDatabase = ClusterDocker.Database("ClusterPi");

export const PiPool = ClusterDocker.SwarmPool("PiPool", { replicas: 2 }).pipe(
  Layer.provide(PiDatabase),
);
