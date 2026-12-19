import * as Namespace from "alchemy/Namespace";
import { makeFrameworkSite, type FrameworkSiteProps } from "./FrameworkSite.ts";

export interface SolidStartProps extends FrameworkSiteProps {
  /**
   * Nitro options forwarded into the nitro plugin the integration appends
   * (prerendering, route rules, storage). `preset` is owned by the deploy
   * target and may not be set here. JSON-serializable values only.
   */
  nitro?: Record<string, unknown>;
}

/**
 * A [SolidStart](https://start.solidjs.com) application on bunny.net, with
 * no container. A pull zone serves the site: the client directory
 * (`/_build/*`, `public/` files, prerendered pages) comes from a storage
 * zone, and every other path renders on demand in a middleware
 * `Bunny.Scripting.EdgeScript` on that pull zone, billed per request.
 *
 * A redeploy uploads only the files that changed, deletes the ones that are
 * gone and purges them from the pull zone.
 *
 * `@alchemy.run/frontend-frameworks` must be installed in your project. A
 * `nitroV2Plugin()` in your `vite.config.*` is rejected: the `nitro` prop is
 * the one home for Nitro options. The server build is one bundled file: it
 * must stay under bunny.net's 10 MB script limit and start within 500 ms,
 * and it runs on Deno's Node compatibility layer, so a dependency with a
 * native addon does not load. During `alchemy dev` the site is the
 * framework's own dev server and no bunny.net resources are created.
 *
 * ### Creating SolidStart sites
 * **Example:** Server-rendered SolidStart app
 * ```typescript
 * const site = yield* Bunny.Website.SolidStart("Web", {
 *   rootDir: "./app",
 * });
 * // site.url → "https://<name>.b-cdn.net"
 * ```
 *
 * **Example:** Server environment
 * ```typescript
 * const apiKey = yield* Config.Redacted("API_KEY");
 * const site = yield* Bunny.Website.SolidStart("Web", {
 *   // API_BASE becomes a script variable, API_KEY a script secret
 *   env: { API_BASE: "https://api.example.com", API_KEY: apiKey },
 * });
 * ```
 *
 * ### Nitro options
 * **Example:** Prerender a route at build time
 * ```typescript
 * const site = yield* Bunny.Website.SolidStart("Web", {
 *   nitro: { prerender: { routes: ["/about"] } },
 * });
 * ```
 *
 * ### Custom domains
 * **Example:** A hostname in a bunny.net DNS zone
 * ```typescript
 * const site = yield* Bunny.Website.SolidStart("Web", {
 *   domain: { name: "www.example.com", dns: Bunny.DNS.Adapter() },
 * });
 * ```
 *
 * @resource
 * @product Website
 */
export const SolidStart = (id: string, props: SolidStartProps = {}) =>
  makeFrameworkSite(id, props, {
    name: "SolidStart",
    framework: "@alchemy.run/frontend-frameworks/solidstart",
    target: "@alchemy.run/frontend-frameworks/solidstart/bunny",
    options: { nitro: props.nitro },
  }).pipe(Namespace.push(id));
