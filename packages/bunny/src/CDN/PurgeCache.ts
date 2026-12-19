import type {
  PurgePullZoneCacheError,
  PurgePullZoneCacheResponse,
} from "@distilled.cloud/bunny/core";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { PullZone } from "./PullZone.ts";

/** What to purge from the bound pull zone. */
export interface PurgeCacheRequest {
  /**
   * Purge only the files the origin tagged with this value in a `CDN-Tag`
   * response header. Omit to purge every file in the zone.
   */
  cacheTag?: string;
}

/**
 * Binding that lets runtime code purge the cache of one bunny.net pull zone:
 * all of it, or the files carrying a cache tag.
 *
 * The host's scoped API key gets `PullZone.Purge` on the bound zone and
 * nothing else: a purge of another zone fails with `Forbidden`. bunny.net
 * answers before the purge has reached every edge server; a whole-zone purge
 * takes a few seconds to show. Works on any host. Provide
 * {@link PurgeCacheHttp} on the host.
 *
 * ### Purging a pull zone
 * **Example:** Purge the whole zone from a Cloudflare Worker
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Site = Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
 *
 * export default class Publisher extends Cloudflare.Worker<Publisher>()(
 *   "Publisher",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const site = yield* Site;
 *     const purgeCache = yield* Bunny.CDN.PurgeCache(site);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         yield* purgeCache();
 *         return HttpServerResponse.text("purged");
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.CDN.PurgeCacheHttp)),
 * ) {}
 * ```
 *
 * **Example:** Purge the files with a cache tag
 * ```typescript
 * // the origin answered these files with `CDN-Tag: product-42`
 * yield* purgeCache({ cacheTag: "product-42" });
 * ```
 *
 * @binding
 * @product CDN
 */
export interface PurgeCache extends Binding.Service<
  PurgeCache,
  "Bunny.CDN.PurgeCache",
  (
    zone: PullZone,
  ) => Effect.Effect<
    (
      request?: PurgeCacheRequest,
    ) => Effect.Effect<PurgePullZoneCacheResponse, PurgePullZoneCacheError, RuntimeContext>
  >
> {}

export const PurgeCache = Binding.Service<PurgeCache>("Bunny.CDN.PurgeCache");
