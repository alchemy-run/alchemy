import * as Bunny from "@alchemy.run/bunny";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as core from "@distilled.cloud/bunny/core";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";

/** The files the bound pull zone serves. */
export const Origin = Bunny.Storage.StorageZone("CdnBindingsOrigin", {});

/** The pull zone every binding is bound to. */
export const Zone = Effect.gen(function* () {
  const origin = yield* Origin;
  return yield* Bunny.CDN.PullZone("CdnBindingsZone", { storageZoneId: origin.storageZoneId });
});

/** A second pull zone, which the host's key must not reach. */
export const OtherZone = Bunny.CDN.PullZone("CdnBindingsOtherZone", {
  originUrl: "https://example.com",
});

/**
 * A Cloudflare Worker using every `Bunny.CDN` binding on one pull zone. One
 * route per binding; each answers `{ ok, result }` or `{ ok, tag, error }` so
 * the test sees the typed error a failure carries. The `/other/*` routes call
 * the same operations with the host's key on the second zone.
 */
export default class CdnBindingsWorker extends Cloudflare.Worker<CdnBindingsWorker>()(
  "BunnyCdnBindingsWorker",
  { main: import.meta.url, compatibility: { flags: ["nodejs_compat"] } },
  Effect.gen(function* () {
    const zone = yield* Zone;
    const other = yield* OtherZone;

    const purgeCache = yield* Bunny.CDN.PurgeCache(zone);
    const purgeUrl = yield* Bunny.CDN.PurgeUrl(zone);
    const getStatistics = yield* Bunny.CDN.GetStatistics(zone);
    const getOptimizerStatistics = yield* Bunny.CDN.GetOptimizerStatistics(zone);
    const getOriginShieldQueueStatistics = yield* Bunny.CDN.GetOriginShieldQueueStatistics(zone);
    const getSafeHopStatistics = yield* Bunny.CDN.GetSafeHopStatistics(zone);

    // The same operations with the host's key and no injected zone.
    const rawPurgeCache = yield* Bunny.BunnyBindings.withCredentials(core.purgePullZoneCache);
    const rawStatistics = yield* Bunny.BunnyBindings.withCredentials(core.getStatistics);
    const rawOptimizer = yield* Bunny.BunnyBindings.withCredentials(
      core.getPullZoneOptimizerStatistics,
    );
    const rawGetZone = yield* Bunny.BunnyBindings.withCredentials(core.getPullZone);

    const zoneId = yield* zone.pullZoneId;
    const hostname = yield* zone.hostname;
    const otherId = yield* other.pullZoneId;
    const otherHostname = yield* other.hostname;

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
        const path = url.searchParams.get("path") ?? "/";
        const cacheTag = url.searchParams.get("tag") ?? undefined;
        const hourly = url.searchParams.get("hourly") === "true";
        switch (url.pathname) {
          case "/purge-cache":
            return yield* respond(purgeCache({ cacheTag }));
          case "/purge-url":
            return yield* respond(
              Effect.flatMap(hostname, (host) => purgeUrl({ url: `https://${host}${path}` })),
            );
          case "/statistics":
            return yield* respond(getStatistics({ hourly, loadErrors: true }));
          case "/optimizer-statistics":
            return yield* respond(getOptimizerStatistics({ hourly }));
          case "/origin-shield-queue-statistics":
            return yield* respond(getOriginShieldQueueStatistics({ hourly }));
          case "/safe-hop-statistics":
            return yield* respond(getSafeHopStatistics({ hourly }));
          case "/other/purge-cache":
            return yield* respond(Effect.flatMap(otherId, (id) => rawPurgeCache({ id })));
          case "/other/purge-url":
            // Through the binding itself: only the key's scope stops it.
            return yield* respond(
              Effect.flatMap(otherHostname, (host) => purgeUrl({ url: `https://${host}${path}` })),
            );
          case "/other/statistics":
            return yield* respond(
              Effect.flatMap(otherId, (pullZone) => rawStatistics({ pullZone })),
            );
          case "/other/optimizer-statistics":
            return yield* respond(
              Effect.flatMap(otherId, (pullZoneId) => rawOptimizer({ pullZoneId })),
            );
          case "/account/statistics":
            // Every pull zone at once: outside the key's one zone.
            return yield* respond(rawStatistics({}));
          case "/zone/read":
            // The bound zone's configuration: outside the key's permissions.
            return yield* respond(
              Effect.flatMap(zoneId, (id) =>
                Effect.map(rawGetZone({ id }), (found) => ({ name: found.Name })),
              ),
            );
          default:
            return HttpServerResponse.text("ok");
        }
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Bunny.CDN.PurgeCacheHttp,
        Bunny.CDN.PurgeUrlHttp,
        Bunny.CDN.GetStatisticsHttp,
        Bunny.CDN.GetOptimizerStatisticsHttp,
        Bunny.CDN.GetOriginShieldQueueStatisticsHttp,
        Bunny.CDN.GetSafeHopStatisticsHttp,
      ),
    ),
  ),
) {}
