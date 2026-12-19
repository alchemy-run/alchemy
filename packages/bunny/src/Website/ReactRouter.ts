import * as Namespace from "alchemy/Namespace";
import { makeFrameworkSite, type FrameworkSiteProps } from "./FrameworkSite.ts";

export interface ReactRouterProps extends FrameworkSiteProps {}

/**
 * A [React Router](https://reactrouter.com) v7 framework-mode application
 * on bunny.net, with no container. A pull zone serves the site: the client
 * directory (`/assets/*`, `public/` files) comes from a storage zone, and
 * every other path (loaders, actions, resource routes, the server render)
 * runs in a middleware `Bunny.Scripting.EdgeScript` on that pull zone,
 * billed per request.
 *
 * A redeploy uploads only the files that changed, deletes the ones that
 * are gone and purges them from the pull zone.
 *
 * `@alchemy.run/frontend-frameworks` must be installed in your project. The
 * server build is one bundled file: it must stay under bunny.net's 10 MB
 * script limit and start within 500 ms, and it runs on Deno's Node
 * compatibility layer, so a dependency with a native addon does not load.
 * During `alchemy dev` the site is React Router's own dev server and no
 * bunny.net resources are created.
 *
 * ### Creating React Router sites
 * **Example:** Server-rendered React Router app
 * ```typescript
 * const site = yield* Bunny.Website.ReactRouter("Web", {
 *   rootDir: "./app",
 * });
 * // site.url → "https://<name>.b-cdn.net"
 * ```
 *
 * **Example:** Server environment
 * ```typescript
 * const apiKey = yield* Config.redacted("API_KEY");
 * const site = yield* Bunny.Website.ReactRouter("Web", {
 *   // API_BASE becomes a script variable, API_KEY a script secret;
 *   // loaders read them from `process.env`
 *   env: { API_BASE: "https://api.example.com", API_KEY: apiKey },
 * });
 * ```
 *
 * ### Custom domains
 * **Example:** A hostname in a bunny.net DNS zone
 * ```typescript
 * const site = yield* Bunny.Website.ReactRouter("Web", {
 *   domain: { name: "www.example.com", dns: Bunny.DNS.Adapter() },
 * });
 * ```
 *
 * @resource
 * @product Website
 */
export const ReactRouter = (id: string, props: ReactRouterProps = {}) =>
  makeFrameworkSite(id, props, {
    name: "ReactRouter",
    framework: "@alchemy.run/frontend-frameworks/react-router",
    target: "@alchemy.run/frontend-frameworks/react-router/bunny",
  }).pipe(Namespace.push(id));
