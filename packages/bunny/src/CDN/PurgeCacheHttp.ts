import * as core from "@distilled.cloud/bunny/core";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as BunnyBindings from "../BunnyBindings.ts";
import { makeHttpPullZoneBinding } from "./PullZoneHttp.ts";
import { PurgeCache } from "./PurgeCache.ts";

/**
 * Runtime layer for {@link PurgeCache} over `POST /pullzone/{id}/purgeCache`.
 * The host's scoped API key holds `PullZone.Purge` on the bound zone.
 *
 * @layer
 * @provides Bunny.CDN.PurgeCache
 * @product CDN
 */
export const PurgeCacheHttp = Layer.effect(
  PurgeCache,
  makeHttpPullZoneBinding({
    operations: BunnyBindings.withCredentials(core.purgePullZoneCache),
    permission: "PullZone.Purge",
    bind: (bind, zone) => bind`Bunny.CDN.PurgeCache(${zone})`,
    makeClient: (purge, pullZoneId) => (request) =>
      Effect.flatMap(pullZoneId, (id) =>
        purge({
          id,
          body: request?.cacheTag === undefined ? undefined : { CacheTag: request.cacheTag },
        }),
      ),
  }),
);
