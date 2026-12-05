/** The database and the runner pool the Claude cluster suite runs on: RDS and ECS Fargate. */
import * as ClusterAWS from "@alchemy.run/effect-cluster/AWS";
import * as Layer from "effect/Layer";

export const ClaudeClusterDatabase = ClusterAWS.Database("ClaudeCluster");

export const ClaudeClusterPool = ClusterAWS.EcsPool("ClaudeClusterPool", { replicas: 1 }).pipe(
  Layer.provide(ClaudeClusterDatabase),
);
