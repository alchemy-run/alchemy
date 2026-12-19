import * as Namespace from "alchemy/Namespace";
import { makeFrameworkSite, type FrameworkSiteProps } from "./FrameworkSite.ts";

export interface NuxtProps extends FrameworkSiteProps {
  /**
   * Nuxt config overrides merged over the project's own `nuxt.config.ts`
   * (a value here wins over the file). For deploy-time values such as
   * per-stage `runtimeConfig`. JSON-serializable values only;
   * `nitro.preset` is owned by the deploy target.
   */
  nuxt?: Record<string, unknown>;
}

/**
 * A [Nuxt](https://nuxt.com) application on bunny.net, with no container. A
 * pull zone serves the site: the client directory (`/_nuxt/*`, `public/`
 * files, prerendered pages) comes from a storage zone, and every other path
 * renders on demand in a middleware `Bunny.Scripting.EdgeScript` on that
 * pull zone, billed per request.
 *
 * A redeploy uploads only the files that changed, deletes the ones that are
 * gone and purges them from the pull zone.
 *
 * `@alchemy.run/frontend-frameworks` must be installed in your project. The
 * server build is one bundled file: it must stay under bunny.net's 10 MB
 * script limit and start within 500 ms, and it runs on Deno's Node
 * compatibility layer, so a dependency with a native addon does not load.
 * During `alchemy dev` the site is the framework's own dev server and no
 * bunny.net resources are created.
 *
 * ### Creating Nuxt sites
 * **Example:** Server-rendered Nuxt app
 * ```typescript
 * const site = yield* Bunny.Website.Nuxt("Web", {
 *   rootDir: "./app",
 * });
 * // site.url → "https://<name>.b-cdn.net"
 * ```
 *
 * **Example:** Server environment
 * ```typescript
 * const apiKey = yield* Config.redacted("API_KEY");
 * const site = yield* Bunny.Website.Nuxt("Web", {
 *   // API_BASE becomes a script variable, API_KEY a script secret
 *   env: { API_BASE: "https://api.example.com", API_KEY: apiKey },
 * });
 * ```
 *
 * ### Config overrides
 * **Example:** Per-stage runtime config
 * ```typescript
 * const site = yield* Bunny.Website.Nuxt("Web", {
 *   nuxt: { runtimeConfig: { public: { apiBase: "https://api.example.com" } } },
 * });
 * ```
 *
 * ### Custom domains
 * **Example:** A hostname in a bunny.net DNS zone
 * ```typescript
 * const site = yield* Bunny.Website.Nuxt("Web", {
 *   domain: { name: "www.example.com", dns: Bunny.DNS.Adapter() },
 * });
 * ```
 *
 * @resource
 * @product Website
 */
export const Nuxt = (id: string, props: NuxtProps = {}) =>
  makeFrameworkSite(id, props, {
    name: "Nuxt",
    framework: "@alchemy.run/frontend-frameworks/nuxt",
    target: "@alchemy.run/frontend-frameworks/nuxt/bunny",
    options: { nuxt: props.nuxt },
  }).pipe(Namespace.push(id));
