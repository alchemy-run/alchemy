import type {
  GetPullZoneOptimizerStatisticsError,
  GetPullZoneOptimizerStatisticsRequest,
  OptimizerStatisticsModel,
} from "@distilled.cloud/bunny/core";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { PullZone } from "./PullZone.ts";

/**
 * Binding that lets runtime code read the Bunny Optimizer statistics of one
 * bunny.net pull zone: requests optimized, traffic saved, compression ratio
 * and processing time, as totals and as charts keyed by time.
 *
 * The request takes a date range (the last 30 days when omitted) and
 * `hourly`; the zone is the bound one. The host's scoped API key gets
 * `PullZone.Statistics` on the bound zone and nothing else. A zone with the optimizer off answers zeros.
 * Works on any host. Provide {@link GetOptimizerStatisticsHttp} on the host.
 *
 * ### Reading optimizer statistics
 * **Example:** Report the traffic the optimizer saved from a Cloudflare Worker
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Site = Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
 *
 * export default class Dashboard extends Cloudflare.Worker<Dashboard>()(
 *   "Dashboard",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const site = yield* Site;
 *     const getOptimizerStatistics = yield* Bunny.CDN.GetOptimizerStatistics(site);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const stats = yield* getOptimizerStatistics();
 *         return yield* HttpServerResponse.json({
 *           optimized: stats.TotalRequestsOptimized,
 *           saved: stats.TotalTrafficSaved,
 *         });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.CDN.GetOptimizerStatisticsHttp)),
 * ) {}
 * ```
 *
 * **Example:** Hourly charts for one day
 * ```typescript
 * const day = yield* getOptimizerStatistics({
 *   dateFrom: "2026-12-18",
 *   dateTo: "2026-12-19",
 *   hourly: true,
 * });
 * ```
 *
 * @binding
 * @product CDN
 */
export interface GetOptimizerStatistics extends Binding.Service<
  GetOptimizerStatistics,
  "Bunny.CDN.GetOptimizerStatistics",
  (
    zone: PullZone,
  ) => Effect.Effect<
    (
      request?: Omit<GetPullZoneOptimizerStatisticsRequest, "pullZoneId">,
    ) => Effect.Effect<
      OptimizerStatisticsModel,
      GetPullZoneOptimizerStatisticsError,
      RuntimeContext
    >
  >
> {}

export const GetOptimizerStatistics = Binding.Service<GetOptimizerStatistics>(
  "Bunny.CDN.GetOptimizerStatistics",
);
