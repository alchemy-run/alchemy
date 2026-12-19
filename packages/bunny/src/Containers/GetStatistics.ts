import type {
  GetApplicationStatisticsChartsError,
  GetApplicationStatisticsChartsRequest,
  GetApplicationUsageSummaryError,
  StatisticsCharts,
  UsageSummary,
} from "@distilled.cloud/bunny/containers";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { Application } from "./Application.ts";

/** What {@link GetStatistics} gives for the bound application. */
export interface GetStatisticsClient {
  /**
   * Charts for a period, keyed by time: CPU, RAM, traffic and storage per
   * pod, instances in total and per region, usage per volume, and the
   * rolling updates of the period. `fromDate` and `granularity` (`Daily`,
   * `Hourly` or `Minute`) are required.
   */
  charts(
    request: Omit<GetApplicationStatisticsChartsRequest, "appId">,
  ): Effect.Effect<StatisticsCharts, GetApplicationStatisticsChartsError, RuntimeContext>;
  /** Latency, total volume size, the month's cost so far and the status. */
  usage(): Effect.Effect<UsageSummary, GetApplicationUsageSummaryError, RuntimeContext>;
}

/**
 * Binding that lets runtime code read the statistics of one bunny.net Magic
 * Containers application: resource charts over a period, and a summary of
 * its latency and monthly cost.
 *
 * The host's scoped API key gets `MagicContainers.Statistics` on the bound
 * application and nothing else. Works on any host. Provide
 * {@link GetStatisticsHttp} on the host.
 *
 * ### Reading an application's statistics
 * **Example:** Report another application's cost and CPU from an Edge Script
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Api = Bunny.Containers.Application("Api", {
 *   image: "ghcr.io/acme/api:1.4.0",
 *   endpoints: { web: { port: 8080 } },
 * });
 *
 * export default class Dashboard extends Bunny.Scripting.EdgeScript<Dashboard>()(
 *   "Dashboard",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const api = yield* Api;
 *     const statistics = yield* Bunny.Containers.GetStatistics(api);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const usage = yield* statistics.usage();
 *         const charts = yield* statistics.charts({
 *           fromDate: "2026-12-18T00:00:00Z",
 *           granularity: "Hourly",
 *         });
 *         return yield* HttpServerResponse.json({
 *           monthlyCost: usage.monthlyCost,
 *           latency: usage.averageLatency,
 *           cpuPerPod: charts.cpuUsageSplitChart,
 *         });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Containers.GetStatisticsHttp)),
 * ) {}
 * ```
 *
 * @binding
 * @product Magic Containers
 */
export interface GetStatistics extends Binding.Service<
  GetStatistics,
  "Bunny.Containers.GetStatistics",
  (application: Application) => Effect.Effect<GetStatisticsClient>
> {}

export const GetStatistics = Binding.Service<GetStatistics>("Bunny.Containers.GetStatistics");
