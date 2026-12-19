import * as core from "@distilled.cloud/bunny/core";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as BunnyBindings from "../BunnyBindings.ts";
import { GetOriginShieldQueueStatistics } from "./GetOriginShieldQueueStatistics.ts";
import { makeHttpPullZoneBinding } from "./PullZoneHttp.ts";

/**
 * Runtime layer for {@link GetOriginShieldQueueStatistics} over `GET /pullzone/{pullZoneId}/originshield/queuestatistics`.
 * The host's scoped API key holds `PullZone.Statistics` on the bound zone.
 *
 * @layer
 * @provides Bunny.CDN.GetOriginShieldQueueStatistics
 * @product CDN
 */
export const GetOriginShieldQueueStatisticsHttp = Layer.effect(
  GetOriginShieldQueueStatistics,
  makeHttpPullZoneBinding({
    operations: BunnyBindings.withCredentials(core.getPullZoneOriginShieldQueueStatistics),
    permission: "PullZone.Statistics",
    bind: (bind, zone) => bind`Bunny.CDN.GetOriginShieldQueueStatistics(${zone})`,
    makeClient: (statistics, pullZoneId) => (request) =>
      Effect.flatMap(pullZoneId, (pullZoneId) => statistics({ ...request, pullZoneId })),
  }),
);
