import type {
  GetAPIGuardianEndpointMetricsError,
  GetApiGuardianEndpointMetricsResponse,
  GetApiGuardianMetricsResponse,
  GetRateLimitMetricsError,
  GetRatelimitMetricsResponse,
  GetShieldZoneAPIGuardianMetricsError,
  GetShieldZoneBotDetectionMetricsError,
  GetShieldZoneBotDetectionMetricsResponse,
  GetShieldZoneDetailedMetricsOverviewError,
  GetShieldZoneDetailedMetricsOverviewRequest,
  GetShieldZoneMetricsOverviewError,
  GetShieldZoneMetricsOverviewResponse,
  GetShieldZoneMonthlyOveragesError,
  GetShieldZoneMonthlyOveragesRequest,
  GetShieldZoneRateLimitMetricsError,
  GetShieldZoneRatelimitMetricsResponse,
  GetShieldZoneUploadScanningMetricsError,
  GetShieldZoneUploadScanningMetricsResponse,
  GetWAFRuleMetricsError,
  GetWafRuleMetricsResponse,
  ShieldOverviewMetrics,
  ShieldZoneMonthlyOveragesResult,
} from "@distilled.cloud/bunny/shield";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { Zone } from "./Zone.ts";

/**
 * Binding that lets runtime code read the security metrics of one bunny.net
 * Shield zone: what the WAF, DDoS mitigation, rate limits, bot detection,
 * upload scanning, access lists and API Guardian logged, challenged and
 * blocked, as totals and per day for the last 28 days, and the zone's
 * request overage for a month.
 *
 * The host's scoped API key gets `Shield.Statistics` on the bound zone and
 * nothing else: it can't read the zone's configuration or its event logs.
 * Every plan answers these reads, the free Basic plan included; a feature
 * the plan doesn't have reports zeros. Works on any host. Provide
 * {@link ReadMetricsHttp} on the host.
 *
 * ### Reading a zone's metrics
 * **Example:** Report blocked requests from a Cloudflare Worker
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Shield = Effect.gen(function* () {
 *   const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
 *   return yield* Bunny.Shield.Zone("Shield", { pullZoneId: cdn.pullZoneId });
 * });
 *
 * export default class Dashboard extends Cloudflare.Worker<Dashboard>()(
 *   "Dashboard",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const shield = yield* Shield;
 *     const metrics = yield* Bunny.Shield.ReadMetrics(shield);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const { data } = yield* metrics.getOverview();
 *         return yield* HttpServerResponse.json({
 *           wafBlocked: data?.waf?.blockedRequests,
 *           ddosMitigated: data?.overview?.dDoSMitigated,
 *           rateLimitBreaches: data?.overview?.ratelimitBreaches,
 *         });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Shield.ReadMetricsHttp)),
 * ) {}
 * ```
 *
 * **Example:** One day in ten-minute steps
 * ```typescript
 * const day = yield* metrics.getDetailedOverview({
 *   StartDate: "2026-12-18",
 *   EndDate: "2026-12-19",
 *   Resolution: 1,
 * });
 * // day.data.waf.metrics.blocked: { "2026-12-18T00:00:00Z": 0, "2026-12-18T00:10:00Z": 0, ... }
 * ```
 *
 * ### Rate limits and rules
 * **Example:** Breaches of every rate limit of the zone
 * ```typescript
 * // A zone without a rate limit has no rate limit metrics.
 * const limits = yield* metrics.getRateLimitMetrics().pipe(
 *   Effect.catchTag("ShieldZoneRateLimitsNotFound", () => Effect.succeed({ data: [] })),
 * );
 * const breaches = (limits.data ?? []).map((limit) => ({
 *   id: limit.ratelimitId,
 *   blocked: limit.overview?.blockedBreaches,
 * }));
 * ```
 *
 * **Example:** How often one managed WAF rule fired
 * ```typescript
 * const rule = yield* metrics.getWafRuleMetrics("942100");
 * // rule.data.totalTriggers, rule.data.overviewPastTwentyEightDays
 * ```
 *
 * ### Usage
 * **Example:** A month's request overage
 * ```typescript
 * const overages = yield* metrics.getMonthlyOverages({ year: 2026, month: 12 });
 * // overages.totalCleanRequests, overages.totalOverage
 * ```
 *
 * @binding
 * @product Shield
 */
export interface ReadMetrics extends Binding.Service<
  ReadMetrics,
  "Bunny.Shield.ReadMetrics",
  (zone: Zone) => Effect.Effect<ReadMetricsClient>
> {}

export const ReadMetrics = Binding.Service<ReadMetrics>("Bunny.Shield.ReadMetrics");

/** Metric reads on the bound Shield zone. */
export interface ReadMetricsClient {
  /** Totals of every Shield feature, and each feature per day for the last 28 days. */
  getOverview(): Effect.Effect<
    GetShieldZoneMetricsOverviewResponse,
    GetShieldZoneMetricsOverviewError,
    RuntimeContext
  >;
  /**
   * Every feature's counters as time series over a date range (the last 30
   * days when omitted), per day or in the steps `Resolution` picks.
   */
  getDetailedOverview(
    request?: Omit<GetShieldZoneDetailedMetricsOverviewRequest, "shieldZoneId">,
  ): Effect.Effect<
    ShieldOverviewMetrics,
    GetShieldZoneDetailedMetricsOverviewError,
    RuntimeContext
  >;
  /**
   * Breaches of each of the zone's rate limits. Fails with
   * `ShieldZoneRateLimitsNotFound` when the zone has none.
   */
  getRateLimitMetrics(): Effect.Effect<
    GetShieldZoneRatelimitMetricsResponse,
    GetShieldZoneRateLimitMetricsError,
    RuntimeContext
  >;
  /**
   * Breaches of one rate limit of the zone, by its `rateLimitId`. A rate
   * limit of another zone fails with `Forbidden`.
   */
  getRateLimitMetricsById(
    rateLimitId: number,
  ): Effect.Effect<GetRatelimitMetricsResponse, GetRateLimitMetricsError, RuntimeContext>;
  /** How often one WAF rule fired, by its rule id (e.g. `942100`). An unknown id reports zeros. */
  getWafRuleMetrics(
    ruleId: string,
  ): Effect.Effect<GetWafRuleMetricsResponse, GetWAFRuleMetricsError, RuntimeContext>;
  /** Requests bot detection logged and challenged. */
  getBotDetectionMetrics(): Effect.Effect<
    GetShieldZoneBotDetectionMetricsResponse,
    GetShieldZoneBotDetectionMetricsError,
    RuntimeContext
  >;
  /** Files upload scanning scanned, logged and blocked. */
  getUploadScanningMetrics(): Effect.Effect<
    GetShieldZoneUploadScanningMetricsResponse,
    GetShieldZoneUploadScanningMetricsError,
    RuntimeContext
  >;
  /** Requests API Guardian inspected, and what it did with them. */
  getApiGuardianMetrics(): Effect.Effect<
    GetApiGuardianMetricsResponse,
    GetShieldZoneAPIGuardianMetricsError,
    RuntimeContext
  >;
  /** The same for one API Guardian endpoint, by its id. An unknown id reports zeros. */
  getApiGuardianEndpointMetrics(
    endpointId: number,
  ): Effect.Effect<
    GetApiGuardianEndpointMetricsResponse,
    GetAPIGuardianEndpointMetricsError,
    RuntimeContext
  >;
  /**
   * Clean requests served in one month and how many were over the plan's
   * allowance, split where the plan changed. A month that is no calendar
   * month fails with `BadRequest`.
   */
  getMonthlyOverages(
    request: Omit<GetShieldZoneMonthlyOveragesRequest, "shieldZoneId">,
  ): Effect.Effect<
    ShieldZoneMonthlyOveragesResult,
    GetShieldZoneMonthlyOveragesError,
    RuntimeContext
  >;
}
