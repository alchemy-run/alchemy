import type {
  GetStatisticsError,
  GetStatisticsRequest,
  StatisticsModel,
} from "@distilled.cloud/bunny/core";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { PullZone } from "./PullZone.ts";

/**
 * Binding that lets runtime code read the traffic statistics of one bunny.net
 * pull zone: bandwidth, requests served, cache hit rate, origin response
 * times and error counts, as totals and as charts keyed by time.
 *
 * The request takes a date range (the last 30 days when omitted) and
 * `hourly`; the zone is the bound one. The host's scoped API key gets
 * `PullZone.Statistics` on the bound zone and nothing else. The account-wide statistics the same call returns
 * without a zone need a key for every pull zone, so the binding always asks
 * for the bound one.
 * Works on any host. Provide {@link GetStatisticsHttp} on the host.
 *
 * ### Reading traffic statistics
 * **Example:** Report the last 30 days from a Cloudflare Worker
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
 *     const getStatistics = yield* Bunny.CDN.GetStatistics(site);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const stats = yield* getStatistics();
 *         return yield* HttpServerResponse.json({
 *           bandwidth: stats.TotalBandwidthUsed,
 *           requests: stats.TotalRequestsServed,
 *           cacheHitRate: stats.CacheHitRate,
 *         });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.CDN.GetStatisticsHttp)),
 * ) {}
 * ```
 *
 * **Example:** Hourly error counts for one day
 * ```typescript
 * const day = yield* getStatistics({
 *   dateFrom: "2026-12-18",
 *   dateTo: "2026-12-19",
 *   hourly: true,
 *   loadErrors: true,
 * });
 * // day.Error5xxChart: { "2026-12-18T00:00:00Z": 0, ... }
 * ```
 *
 * @binding
 * @product CDN
 */
export interface GetStatistics extends Binding.Service<
  GetStatistics,
  "Bunny.CDN.GetStatistics",
  (
    zone: PullZone,
  ) => Effect.Effect<
    (
      request?: Omit<GetStatisticsRequest, "pullZone">,
    ) => Effect.Effect<StatisticsModel, GetStatisticsError, RuntimeContext>
  >
> {}

export const GetStatistics = Binding.Service<GetStatistics>("Bunny.CDN.GetStatistics");
