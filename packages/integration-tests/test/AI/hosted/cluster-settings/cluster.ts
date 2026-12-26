/** The database and the runner pool the settings suite runs on. */
import * as ClusterDocker from "@alchemy.run/effect-cluster/Docker";
import * as Layer from "effect/Layer";

export const SettingsDatabase = ClusterDocker.Database("ClusterSettings");

export const SettingsPool = ClusterDocker.SwarmPool("SettingsPool", { replicas: 1 }).pipe(
  Layer.provide(SettingsDatabase),
);
