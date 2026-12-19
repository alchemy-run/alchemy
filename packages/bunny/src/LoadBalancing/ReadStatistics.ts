import type {
  GetLoadBalancerStatisticsError,
  GetLoadBalancerStatisticsRequest,
  GetLoadBalancerUsageError,
  GetLoadBalancerUsageRequest,
  ListLoadBalancerPullZonesError,
  ListLoadBalancerPullZonesRequest,
  ListLoadBalancerPullZonesResponse,
  LoadBalancerStatisticsModel,
  LoadBalancerUsageModel,
} from "@distilled.cloud/bunny/core";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { LoadBalancer } from "./LoadBalancer.ts";

/**
 * Binding that lets runtime code read how one bunny.net load balancer is
 * doing: requests and traffic per origin and origin group, origin latency
 * and failures, the current month's usage against the included requests,
 * and the pull zones attached to it.
 *
 * The host's scoped API key gets `LoadBalancer.Statistics` on the bound load
 * balancer and nothing else: it can't read or change its origins. The
 * account-wide roll-up (`GET /loadbalancer/statistics`) is not part of the
 * binding: bunny.net refuses it to a key limited to one load balancer.
 * Works on any host. Provide {@link ReadStatisticsHttp} on the host.
 *
 * ### Reading statistics
 * **Example:** Report origin failures from a Cloudflare Worker
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Api = Bunny.LoadBalancing.LoadBalancer("Api", {});
 *
 * export default class Monitor extends Cloudflare.Worker<Monitor>()(
 *   "Monitor",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const api = yield* Api;
 *     const statistics = yield* Bunny.LoadBalancing.ReadStatistics(api);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const stats = yield* statistics.getStatistics();
 *         return yield* HttpServerResponse.json({
 *           requests: stats.Summary?.TotalRequests,
 *           allOriginsDown: stats.Summary?.AllOriginsExhausted,
 *           failures: stats.OriginFailures ?? [],
 *         });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.LoadBalancing.ReadStatisticsHttp)),
 * ) {}
 * ```
 *
 * **Example:** One day, hour by hour
 * ```typescript
 * const day = yield* statistics.getStatistics({
 *   from: "2026-12-18T00:00:00Z",
 *   to: "2026-12-19T00:00:00Z",
 *   hourly: true,
 * });
 * ```
 *
 * ### Usage
 * **Example:** Alert before the included requests run out
 * ```typescript
 * const usage = yield* statistics.getUsage();
 * const used = (usage.CurrentRequests ?? 0) / (usage.IncludedRequests ?? 1);
 * if (used > 0.8) yield* Effect.logWarning(`load balancer at ${Math.round(used * 100)}%`);
 * ```
 *
 * ### Attached pull zones
 * **Example:** List the pull zones sending traffic through the load balancer
 * ```typescript
 * const zones = yield* statistics.listPullZones();
 * // [{ PullZoneId, Hostname, TrafficServed }, ...]
 * ```
 *
 * @binding
 * @product Load Balancer
 */
export interface ReadStatistics extends Binding.Service<
  ReadStatistics,
  "Bunny.LoadBalancing.ReadStatistics",
  (loadBalancer: LoadBalancer) => Effect.Effect<ReadStatisticsClient>
> {}

export const ReadStatistics = Binding.Service<ReadStatistics>("Bunny.LoadBalancing.ReadStatistics");

/** Statistics reads on the bound load balancer. */
export interface ReadStatisticsClient {
  /**
   * Requests, traffic, latency and failures per origin and origin group over
   * a date range (the last 30 days when omitted), per day or `hourly`.
   */
  getStatistics(
    request?: Omit<GetLoadBalancerStatisticsRequest, "loadBalancerId">,
  ): Effect.Effect<LoadBalancerStatisticsModel, GetLoadBalancerStatisticsError, RuntimeContext>;
  /** Requests served in a billing month (the current one when omitted) against the included ones. */
  getUsage(
    request?: Omit<GetLoadBalancerUsageRequest, "loadBalancerId">,
  ): Effect.Effect<LoadBalancerUsageModel, GetLoadBalancerUsageError, RuntimeContext>;
  /** The pull zones attached to the load balancer, with the traffic each sent through it. */
  listPullZones(
    request?: Omit<ListLoadBalancerPullZonesRequest, "loadBalancerId">,
  ): Effect.Effect<
    ListLoadBalancerPullZonesResponse,
    ListLoadBalancerPullZonesError,
    RuntimeContext
  >;
}
