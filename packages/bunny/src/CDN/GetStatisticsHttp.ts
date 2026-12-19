import * as core from "@distilled.cloud/bunny/core";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as BunnyBindings from "../BunnyBindings.ts";
import { GetStatistics } from "./GetStatistics.ts";
import { makeHttpPullZoneBinding } from "./PullZoneHttp.ts";

/**
 * Runtime layer for {@link GetStatistics} over `GET /statistics`.
 * The host's scoped API key holds `PullZone.Statistics` on the bound zone.
 *
 * @layer
 * @provides Bunny.CDN.GetStatistics
 * @product CDN
 */
export const GetStatisticsHttp = Layer.effect(
  GetStatistics,
  makeHttpPullZoneBinding({
    operations: BunnyBindings.withCredentials(core.getStatistics),
    permission: "PullZone.Statistics",
    bind: (bind, zone) => bind`Bunny.CDN.GetStatistics(${zone})`,
    makeClient: (statistics, pullZoneId) => (request) =>
      Effect.flatMap(pullZoneId, (pullZone) => statistics({ ...request, pullZone })),
  }),
);
