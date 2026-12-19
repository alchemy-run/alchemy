import * as Namespace from "alchemy/Namespace";
import { makeFrameworkSite, type FrameworkSiteProps } from "./FrameworkSite.ts";

export interface SvelteKitProps extends FrameworkSiteProps {
  /**
   * SvelteKit config overrides, deep-merged over the project's
   * `svelte.config.js` `kit` options (a value here wins over the file).
   * JSON-serializable values only; `adapter` is owned by the bunny.net
   * deploy target.
   */
  kit?: Record<string, unknown>;
}

/**
 * A [SvelteKit](https://svelte.dev/docs/kit) application on bunny.net, with
 * no container. A pull zone serves the site: the client directory
 * (`/_app/immutable/*`, `static/` files, prerendered pages) comes from a
 * storage zone, and every other path (server `load` functions, form
 * actions, `+server` endpoints) runs in a middleware
 * `Bunny.Scripting.EdgeScript` on that pull zone, billed per request.
 *
 * A redeploy uploads only the files that changed, deletes the ones that
 * are gone and purges them from the pull zone.
 *
 * `@alchemy.run/frontend-frameworks` must be installed in your project, and
 * your `svelte.config.js` needs no adapter. The server build is one bundled
 * file: it must stay under bunny.net's 10 MB script limit and start within
 * 500 ms, and it runs on Deno's Node compatibility layer, so a dependency
 * with a native addon does not load. During `alchemy dev` the site is
 * SvelteKit's own dev server and no bunny.net resources are created.
 *
 * ### Creating SvelteKit sites
 * **Example:** Server-rendered SvelteKit app
 * ```typescript
 * const site = yield* Bunny.Website.SvelteKit("Web", {
 *   rootDir: "./app",
 * });
 * // site.url → "https://<name>.b-cdn.net"
 * ```
 *
 * **Example:** Server environment
 * ```typescript
 * const apiKey = yield* Config.Redacted("API_KEY");
 * const site = yield* Bunny.Website.SvelteKit("Web", {
 *   // API_BASE becomes a script variable, API_KEY a script secret;
 *   // read them with `$env/dynamic/private`
 *   env: { API_BASE: "https://api.example.com", API_KEY: apiKey },
 * });
 * ```
 *
 * ### Kit configuration
 * **Example:** Override kit options at deploy time
 * ```typescript
 * const site = yield* Bunny.Website.SvelteKit("Web", {
 *   kit: { paths: { relative: false } },
 * });
 * ```
 *
 * ### Custom domains
 * **Example:** A hostname in a bunny.net DNS zone
 * ```typescript
 * const site = yield* Bunny.Website.SvelteKit("Web", {
 *   domain: { name: "www.example.com", dns: Bunny.DNS.Adapter() },
 * });
 * ```
 *
 * @resource
 * @product Website
 */
export const SvelteKit = (id: string, props: SvelteKitProps = {}) =>
  makeFrameworkSite(id, props, {
    name: "SvelteKit",
    framework: "@alchemy.run/frontend-frameworks/sveltekit",
    target: "@alchemy.run/frontend-frameworks/sveltekit/bunny",
    options: props.kit === undefined ? undefined : { kit: props.kit },
  }).pipe(Namespace.push(id));
