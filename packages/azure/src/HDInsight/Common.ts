import * as hdinsight from "@distilled.cloud/azure/hdinsight";
import * as Effect from "effect/Effect";
import { orUndefinedIfNotFound, stackAndStage } from "../Arm.ts";
import { canonicalJson as canonical } from "../internal/Json.ts";
export { canonical };

/** Observe an HDInsight cluster; `undefined` when it does not exist. */
export const getCluster = (
  subscriptionId: string,
  resourceGroupName: string,
  clusterName: string,
) =>
  orUndefinedIfNotFound(hdinsight.GetCluster({ subscriptionId, resourceGroupName, clusterName }));

/**
 * Cluster extensions carry no tags. They count as owned when their parent
 * cluster carries this stack's and stage's ownership tags.
 */
export const clusterOwnedByStage = Effect.fn(function* (
  subscriptionId: string,
  resourceGroupName: string,
  clusterName: string,
) {
  const observed = yield* getCluster(subscriptionId, resourceGroupName, clusterName);
  const { stack, stage } = yield* stackAndStage;
  return (
    observed?.tags?.["alchemy::stack"] === stack && observed?.tags?.["alchemy::stage"] === stage
  );
});

export const lower = (value: string | undefined) => value?.toLowerCase();

/** ARM may report locations by display name (`East US`). */
export const normalizeLocation = (value: string | undefined) =>
  value?.replace(/\s+/g, "").toLowerCase();
