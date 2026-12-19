import * as Namespace from "alchemy/Namespace";
import { makeFrameworkSite, type FrameworkSiteProps } from "./FrameworkSite.ts";

export type TanStackStartProps = FrameworkSiteProps;

/**
 * A [TanStack Start](https://tanstack.com/start) application on bunny.net,
 * with no container. A pull zone serves the site: the client directory
 * (`/assets/*`, `public/` files) comes from a storage zone, and every other
 * path renders on demand in a middleware `Bunny.Scripting.EdgeScript` on
 * that pull zone, billed per request.
 *
 * A redeploy uploads only the files that changed, deletes the ones that are
 * gone and purges them from the pull zone.
 *
 * `@alchemy.run/frontend-frameworks` must be installed in your project. Your
 * `vite.config.ts` needs no adapter: the integration drives the project's
 * own `vite build` and wraps the server entry's fetch handler. The server
 * build is one bundled file: it must stay under bunny.net's 10 MB script
 * limit and start within 500 ms, and it runs on Deno's Node compatibility
 * layer, so a dependency with a native addon does not load. During `alchemy
 * dev` the site is the framework's own dev server and no bunny.net resources
 * are created.
 *
 * ### Creating TanStack Start sites
 * **Example:** Server-rendered TanStack Start app
 * ```typescript
 * const site = yield* Bunny.Website.TanStackStart("Web", {
 *   rootDir: "./app",
 * });
 * // site.url → "https://<name>.b-cdn.net"
 * ```
 *
 * **Example:** Server environment
 * ```typescript
 * const apiKey = yield* Config.Redacted("API_KEY");
 * const site = yield* Bunny.Website.TanStackStart("Web", {
 *   // API_BASE becomes a script variable, API_KEY a script secret
 *   env: { API_BASE: "https://api.example.com", API_KEY: apiKey },
 * });
 * ```
 *
 * ### Custom domains
 * **Example:** A hostname in a bunny.net DNS zone
 * ```typescript
 * const site = yield* Bunny.Website.TanStackStart("Web", {
 *   domain: { name: "www.example.com", dns: Bunny.DNS.Adapter() },
 * });
 * ```
 *
 * @resource
 * @product Website
 */
export const TanStackStart = (id: string, props: TanStackStartProps = {}) =>
  makeFrameworkSite(id, props, {
    name: "TanStackStart",
    framework: "@alchemy.run/frontend-frameworks/tanstack-start",
    target: "@alchemy.run/frontend-frameworks/tanstack-start/bunny",
  }).pipe(Namespace.push(id));
