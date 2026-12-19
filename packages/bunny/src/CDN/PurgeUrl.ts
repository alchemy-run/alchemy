import type { PurgeUrlError, PurgeUrlRequest, PurgeUrlResponse } from "@distilled.cloud/bunny/core";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { PullZone } from "./PullZone.ts";

/**
 * Binding that lets runtime code purge single URLs of one bunny.net pull
 * zone from the CDN cache.
 *
 * `url` is the full URL as visitors request it, on any hostname of the bound
 * zone; end it with `*` to purge everything under a path. The purge call is
 * account-level and takes no zone id, but bunny.net matches the URL's
 * hostname to its pull zone and checks the key against it: the host's scoped
 * API key gets `PullZone.Purge` on the bound zone only, and a URL of another
 * zone, or of no zone, fails with `Forbidden`. Works on any host. Provide
 * {@link PurgeUrlHttp} on the host.
 *
 * ### Purging a URL
 * **Example:** Purge one file after it changed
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
 *     const purgeUrl = yield* Bunny.CDN.PurgeUrl(site);
 *     const hostname = yield* site.hostname;
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const host = yield* hostname;
 *         yield* purgeUrl({ url: `https://${host}/index.html` });
 *         return HttpServerResponse.text("purged");
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.CDN.PurgeUrlHttp)),
 * ) {}
 * ```
 *
 * **Example:** Purge everything under a path
 * ```typescript
 * yield* purgeUrl({ url: `https://${host}/images/*` });
 * ```
 *
 * @binding
 * @product CDN
 */
export interface PurgeUrl extends Binding.Service<
  PurgeUrl,
  "Bunny.CDN.PurgeUrl",
  (
    zone: PullZone,
  ) => Effect.Effect<
    (request: PurgeUrlRequest) => Effect.Effect<PurgeUrlResponse, PurgeUrlError, RuntimeContext>
  >
> {}

export const PurgeUrl = Binding.Service<PurgeUrl>("Bunny.CDN.PurgeUrl");
