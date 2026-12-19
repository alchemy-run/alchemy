import type {
  GetPullZoneOriginShieldQueueStatisticsError,
  GetPullZoneOriginShieldQueueStatisticsRequest,
  OriginShieldConcurrencyStatisticsModel,
} from "@distilled.cloud/bunny/core";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { PullZone } from "./PullZone.ts";

/**
 * Binding that lets runtime code read the origin shield queue statistics of
 * one bunny.net pull zone: how many requests the shield sent to the origin
 * at once and how many it queued, as charts keyed by time.
 *
 * The request takes a date range (the last 30 days when omitted) and
 * `hourly`; the zone is the bound one. The host's scoped API key gets
 * `PullZone.Statistics` on the bound zone and nothing else. A zone with origin shield off answers zeros.
 * Works on any host. Provide {@link GetOriginShieldQueueStatisticsHttp} on the host.
 *
 * ### Reading origin shield queue statistics
 * **Example:** Report queued origin requests from a Cloudflare Worker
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
 *     const getOriginShieldQueueStatistics = yield* Bunny.CDN.GetOriginShieldQueueStatistics(site);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const stats = yield* getOriginShieldQueueStatistics();
 *         return yield* HttpServerResponse.json({
 *           concurrent: stats.ConcurrentRequestsChart,
 *           queued: stats.QueuedRequestsChart,
 *         });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.CDN.GetOriginShieldQueueStatisticsHttp)),
 * ) {}
 * ```
 *
 * **Example:** Hourly charts for one day
 * ```typescript
 * const day = yield* getOriginShieldQueueStatistics({
 *   dateFrom: "2026-12-18",
 *   dateTo: "2026-12-19",
 *   hourly: true,
 * });
 * ```
 *
 * @binding
 * @product CDN
 */
export interface GetOriginShieldQueueStatistics extends Binding.Service<
  GetOriginShieldQueueStatistics,
  "Bunny.CDN.GetOriginShieldQueueStatistics",
  (
    zone: PullZone,
  ) => Effect.Effect<
    (
      request?: Omit<GetPullZoneOriginShieldQueueStatisticsRequest, "pullZoneId">,
    ) => Effect.Effect<
      OriginShieldConcurrencyStatisticsModel,
      GetPullZoneOriginShieldQueueStatisticsError,
      RuntimeContext
    >
  >
> {}

export const GetOriginShieldQueueStatistics = Binding.Service<GetOriginShieldQueueStatistics>(
  "Bunny.CDN.GetOriginShieldQueueStatistics",
);
