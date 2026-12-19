import * as core from "@distilled.cloud/bunny/core";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as BunnyBindings from "../BunnyBindings.ts";
import { makeScopedKeyBinding } from "../internal/ScopedKeyBinding.ts";
import type { LoadBalancer } from "./LoadBalancer.ts";
import { ReadStatistics } from "./ReadStatistics.ts";

/**
 * Runtime layer for {@link ReadStatistics} over
 * `GET /loadbalancer/{id}/statistics`, `/usage` and `/pullzones`. The host's
 * scoped API key holds `LoadBalancer.Statistics` on the bound load balancer.
 *
 * @layer
 * @provides Bunny.LoadBalancing.ReadStatistics
 * @product Load Balancer
 */
export const ReadStatisticsHttp = Layer.effect(
  ReadStatistics,
  makeScopedKeyBinding({
    operations: Effect.all({
      statistics: BunnyBindings.withCredentials(core.getLoadBalancerStatistics),
      usage: BunnyBindings.withCredentials(core.getLoadBalancerUsage),
      pullZones: BunnyBindings.withCredentials(core.listLoadBalancerPullZones),
    }),
    id: (loadBalancer: LoadBalancer) => loadBalancer.loadBalancerId,
    grant: (loadBalancer) => ({
      permissions: ["LoadBalancer.Statistics"],
      resources: { loadbalancer: [loadBalancer.loadBalancerId] },
    }),
    bind: (bind, loadBalancer) => bind`Bunny.LoadBalancing.ReadStatistics(${loadBalancer})`,
    makeClient: (operations, loadBalancerId) => ({
      getStatistics: (request) =>
        Effect.flatMap(loadBalancerId, (loadBalancerId) =>
          operations.statistics({ ...request, loadBalancerId }),
        ),
      getUsage: (request) =>
        Effect.flatMap(loadBalancerId, (loadBalancerId) =>
          operations.usage({ ...request, loadBalancerId }),
        ),
      listPullZones: (request) =>
        Effect.flatMap(loadBalancerId, (loadBalancerId) =>
          operations.pullZones({ ...request, loadBalancerId }),
        ),
    }),
  }),
);
