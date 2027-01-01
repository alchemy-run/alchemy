/** The Railway suite's cluster: Postgres and runners in one Railway project. */
import * as ClusterRailway from "@alchemy.run/effect-cluster/Railway";
import * as Railway from "@alchemy.run/railway";
import * as Layer from "effect/Layer";
import { getCurrentVersion } from "effect/Version";

export const Project = Railway.Project("ClusterRailwayProject");

export const Database = ClusterRailway.Database("Cluster", { project: Project });

export const Default = ClusterRailway.ServicePool("Default", { replicas: 2 }).pipe(
  Layer.provide(Database),
);

/** A pool of its own for the external program. */
export const Legacy = ClusterRailway.ServicePool("Legacy", {
  replicas: 1,
  build: { install: { effect: getCurrentVersion() } },
}).pipe(Layer.provide(Database));
