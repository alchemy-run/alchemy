import * as core from "@distilled.cloud/bunny/core";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as BunnyBindings from "../BunnyBindings.ts";
import { GetSafeHopStatistics } from "./GetSafeHopStatistics.ts";
import { makeHttpPullZoneBinding } from "./PullZoneHttp.ts";

/**
 * Runtime layer for {@link GetSafeHopStatistics} over `GET /pullzone/{pullZoneId}/safehop/statistics`.
 * The host's scoped API key holds `PullZone.Statistics` on the bound zone.
 *
 * @layer
 * @provides Bunny.CDN.GetSafeHopStatistics
 * @product CDN
 */
export const GetSafeHopStatisticsHttp = Layer.effect(
  GetSafeHopStatistics,
  makeHttpPullZoneBinding({
    operations: BunnyBindings.withCredentials(core.getPullZoneSafeHopStatistics),
    permission: "PullZone.Statistics",
    bind: (bind, zone) => bind`Bunny.CDN.GetSafeHopStatistics(${zone})`,
    makeClient: (statistics, pullZoneId) => (request) =>
      Effect.flatMap(pullZoneId, (pullZoneId) => statistics({ ...request, pullZoneId })),
  }),
);
