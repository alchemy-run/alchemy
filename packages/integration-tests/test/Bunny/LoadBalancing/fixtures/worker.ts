import * as Bunny from "@alchemy.run/bunny";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as core from "@distilled.cloud/bunny/core";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/** The load balancer the binding is bound to. */
export const Balancer = Bunny.LoadBalancing.LoadBalancer("LbBindingsBalancer", {});

/** A second load balancer, which the host's key must not reach. */
export const OtherBalancer = Bunny.LoadBalancing.LoadBalancer("LbBindingsOtherBalancer", {});

/**
 * A Cloudflare Worker using the `Bunny.LoadBalancing` binding on one load
 * balancer. One route per operation; each answers `{ ok, result }` or
 * `{ ok, tag, error }` so the test sees the typed error a failure carries.
 * The `/other/*` routes call the same operations with the host's key on the
 * second load balancer.
 */
export default class LbBindingsWorker extends Cloudflare.Worker<LbBindingsWorker>()(
  "BunnyLbBindingsWorker",
  { main: import.meta.url, compatibility: { flags: ["nodejs_compat"] } },
  Effect.gen(function* () {
    const balancer = yield* Balancer;
    const other = yield* OtherBalancer;

    const statistics = yield* Bunny.LoadBalancing.ReadStatistics(balancer);

    // The same operations with the host's key and no injected load balancer.
    const rawStatistics = yield* Bunny.BunnyBindings.withCredentials(
      core.getLoadBalancerStatistics,
    );
    const rawUsage = yield* Bunny.BunnyBindings.withCredentials(core.getLoadBalancerUsage);
    const rawPullZones = yield* Bunny.BunnyBindings.withCredentials(core.listLoadBalancerPullZones);
    const rawAccount = yield* Bunny.BunnyBindings.withCredentials(
      core.getLoadBalancerAccountStatistics,
    );
    const rawGet = yield* Bunny.BunnyBindings.withCredentials(core.getLoadBalancer);

    const balancerId = yield* balancer.loadBalancerId;
    const otherId = yield* other.loadBalancerId;

    const respond = <A, E extends { readonly _tag: string }>(
      effect: Effect.Effect<A, E, RuntimeContext>,
    ) =>
      effect.pipe(
        Effect.flatMap((result) => HttpServerResponse.json({ ok: true, result })),
        Effect.catch((error) =>
          HttpServerResponse.json({ ok: false, tag: error._tag, error: String(error) }),
        ),
        Effect.catchCause((cause) =>
          HttpServerResponse.json(
            { ok: false, tag: "Defect", error: Cause.pretty(cause) },
            { status: 500 },
          ),
        ),
      );

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://worker");
        const from = url.searchParams.get("from") ?? undefined;
        const to = url.searchParams.get("to") ?? undefined;
        switch (url.pathname) {
          case "/statistics":
            return yield* respond(
              statistics.getStatistics({ from, to, hourly: from !== undefined }),
            );
          case "/usage":
            return yield* respond(statistics.getUsage());
          case "/pull-zones":
            return yield* respond(statistics.listPullZones());
          case "/other/statistics":
            return yield* respond(
              Effect.flatMap(otherId, (loadBalancerId) => rawStatistics({ loadBalancerId })),
            );
          case "/other/usage":
            return yield* respond(
              Effect.flatMap(otherId, (loadBalancerId) => rawUsage({ loadBalancerId })),
            );
          case "/other/pull-zones":
            return yield* respond(
              Effect.flatMap(otherId, (loadBalancerId) => rawPullZones({ loadBalancerId })),
            );
          case "/account/statistics":
            // Every load balancer at once: outside the key's one.
            return yield* respond(rawAccount({}));
          case "/balancer/read":
            // The bound load balancer's configuration: outside the key's permissions.
            return yield* respond(
              Effect.flatMap(balancerId, (loadBalancerId) =>
                Effect.map(rawGet({ loadBalancerId }), (found) => ({ name: found.Name })),
              ),
            );
          default:
            return HttpServerResponse.text("ok");
        }
      }),
    };
  }).pipe(Effect.provide(Bunny.LoadBalancing.ReadStatisticsHttp)),
) {}
