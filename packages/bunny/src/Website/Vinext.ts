import * as Namespace from "alchemy/Namespace";
import { makeFrameworkSite, type FrameworkSiteProps } from "./FrameworkSite.ts";

/**
 * The framework-integration module that drives vinext's Vite build and is
 * also its bunny.net Edge Scripting deploy target.
 */
export const VINEXT_BUNNY_FRAMEWORK_SPECIFIER = "@alchemy.run/frontend-frameworks/vinext/bunny";

export interface VinextProps extends FrameworkSiteProps {}

/**
 * A [vinext](https://vinext.dev) App Router application on bunny.net, with
 * no container. A pull zone serves the site: the client build
 * (`/_next/static/*`, `public/` files) comes from a storage zone, and every
 * other path (pages, route handlers, `/_next/image`) renders in a
 * middleware `Bunny.Scripting.EdgeScript` on that pull zone, billed per
 * request. The edge keeps what vinext marks cacheable (a static page, an
 * ISR page for its `revalidate` window), and a deploy purges it.
 *
 * The build runs through `@alchemy.run/frontend-frameworks/vinext/bunny`:
 * install that package in your project, alongside `vinext`, `react`,
 * `react-dom`, `react-server-dom-webpack` and `vite`. The target wraps
 * vinext's App Router fetch handler (`dist/server/index.js`) and bundles
 * React into it, so the script is one file: it must stay under bunny.net's
 * 10 MB script limit and start within 500 ms. Pages Router builds are not
 * supported: the build fails without an App Router entry.
 *
 * The script runs on Deno's Node compatibility layer, which refuses
 * `node:vm`, `node:child_process` and `node:worker_threads`: a dependency
 * that calls one at request time throws. There is no image optimizer:
 * `/_next/image` redirects to the source image. ISR and `"use cache"`
 * keep their data in the script's memory, which bunny.net discards whenever
 * it starts a new instance. During `alchemy dev` the site is `vinext dev`
 * and no bunny.net resources are created.
 *
 * ### Creating vinext sites
 * **Example:** App Router app
 * ```typescript
 * const site = yield* Bunny.Website.Vinext("Web", {
 *   rootDir: "./app",
 * });
 * // site.url → "https://<name>.b-cdn.net"
 * ```
 *
 * **Example:** Server environment read by a route handler
 * ```typescript
 * const apiKey = yield* Config.Redacted("API_KEY");
 * const site = yield* Bunny.Website.Vinext("Web", {
 *   // GREETING becomes a script variable, API_KEY a script secret
 *   env: { GREETING: "Hello from vinext!", API_KEY: apiKey },
 * });
 * // app/api/hello/route.ts
 * // export const GET = () => Response.json({ greeting: process.env.GREETING });
 * ```
 *
 * ### Custom domains
 * **Example:** A hostname in a bunny.net DNS zone
 * ```typescript
 * const site = yield* Bunny.Website.Vinext("Web", {
 *   domain: { name: "www.example.com", dns: Bunny.DNS.Adapter() },
 * });
 * ```
 *
 * @resource
 * @product Website
 */
export const Vinext = (id: string, props: VinextProps = {}) =>
  makeFrameworkSite(id, props, {
    name: "Vinext",
    framework: VINEXT_BUNNY_FRAMEWORK_SPECIFIER,
    target: VINEXT_BUNNY_FRAMEWORK_SPECIFIER,
  }).pipe(Namespace.push(id));
