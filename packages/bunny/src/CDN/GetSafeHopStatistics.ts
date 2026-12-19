import type {
  GetPullZoneSafeHopStatisticsError,
  GetPullZoneSafeHopStatisticsRequest,
  SafeHopStatisticsModel,
} from "@distilled.cloud/bunny/core";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { PullZone } from "./PullZone.ts";

/**
 * Binding that lets runtime code read the SafeHop statistics of one bunny.net
 * pull zone: origin requests bunny.net retried and the ones a retry saved,
 * as totals and as charts keyed by time.
 *
 * The request takes a date range (the last 30 days when omitted) and
 * `hourly`; the zone is the bound one. The host's scoped API key gets
 * `PullZone.Statistics` on the bound zone and nothing else.
 * Works on any host. Provide {@link GetSafeHopStatisticsHttp} on the host.
 *
 * ### Reading SafeHop statistics
 * **Example:** Report retried origin requests from a Cloudflare Worker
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
 *     const getSafeHopStatistics = yield* Bunny.CDN.GetSafeHopStatistics(site);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const stats = yield* getSafeHopStatistics();
 *         return yield* HttpServerResponse.json({
 *           retried: stats.TotalRequestsRetried,
 *           saved: stats.TotalRequestsSaved,
 *         });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.CDN.GetSafeHopStatisticsHttp)),
 * ) {}
 * ```
 *
 * **Example:** Hourly charts for one day
 * ```typescript
 * const day = yield* getSafeHopStatistics({
 *   dateFrom: "2026-12-18",
 *   dateTo: "2026-12-19",
 *   hourly: true,
 * });
 * ```
 *
 * @binding
 * @product CDN
 */
export interface GetSafeHopStatistics extends Binding.Service<
  GetSafeHopStatistics,
  "Bunny.CDN.GetSafeHopStatistics",
  (
    zone: PullZone,
  ) => Effect.Effect<
    (
      request?: Omit<GetPullZoneSafeHopStatisticsRequest, "pullZoneId">,
    ) => Effect.Effect<SafeHopStatisticsModel, GetPullZoneSafeHopStatisticsError, RuntimeContext>
  >
> {}

export const GetSafeHopStatistics = Binding.Service<GetSafeHopStatistics>(
  "Bunny.CDN.GetSafeHopStatistics",
);
