import * as core from "@distilled.cloud/bunny/core";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as BunnyBindings from "../BunnyBindings.ts";
import { GetOptimizerStatistics } from "./GetOptimizerStatistics.ts";
import { makeHttpPullZoneBinding } from "./PullZoneHttp.ts";

/**
 * Runtime layer for {@link GetOptimizerStatistics} over `GET /pullzone/{pullZoneId}/optimizer/statistics`.
 * The host's scoped API key holds `PullZone.Statistics` on the bound zone.
 *
 * @layer
 * @provides Bunny.CDN.GetOptimizerStatistics
 * @product CDN
 */
export const GetOptimizerStatisticsHttp = Layer.effect(
  GetOptimizerStatistics,
  makeHttpPullZoneBinding({
    operations: BunnyBindings.withCredentials(core.getPullZoneOptimizerStatistics),
    permission: "PullZone.Statistics",
    bind: (bind, zone) => bind`Bunny.CDN.GetOptimizerStatistics(${zone})`,
    makeClient: (statistics, pullZoneId) => (request) =>
      Effect.flatMap(pullZoneId, (pullZoneId) => statistics({ ...request, pullZoneId })),
  }),
);
