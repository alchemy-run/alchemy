import * as containers from "@distilled.cloud/bunny/containers";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as BunnyBindings from "../BunnyBindings.ts";
import { makeHttpApplicationBinding } from "./ApplicationHttp.ts";
import { GetStatistics } from "./GetStatistics.ts";

/**
 * Runtime layer for {@link GetStatistics} over
 * `GET /mc/apps/{appId}/statistics/charts` and `.../usage`. The host's scoped
 * API key holds `MagicContainers.Statistics` on the bound application.
 *
 * @layer
 * @provides Bunny.Containers.GetStatistics
 * @product Magic Containers
 */
export const GetStatisticsHttp = Layer.effect(
  GetStatistics,
  makeHttpApplicationBinding({
    operations: Effect.all({
      charts: BunnyBindings.withCredentials(containers.getApplicationStatisticsCharts),
      usage: BunnyBindings.withCredentials(containers.getApplicationUsageSummary),
    }),
    permission: "MagicContainers.Statistics",
    bind: (bind, application) => bind`Bunny.Containers.GetStatistics(${application})`,
    makeClient: (statistics, appId) => ({
      charts: (request) =>
        Effect.flatMap(appId, (appId) => statistics.charts({ ...request, appId })),
      usage: () => Effect.flatMap(appId, (appId) => statistics.usage({ appId })),
    }),
  }),
);
