import * as Namespace from "alchemy/Namespace";
import { makeFrameworkSite, type FrameworkSiteProps } from "./FrameworkSite.ts";

export interface WakuProps extends FrameworkSiteProps {
  /**
   * Waku config overrides merged over the project's `waku.config.*`
   * (per key; a value here wins).
   */
  waku?: {
    /** Waku `srcDir`, relative to `rootDir`. @default "src" */
    srcDir?: string;
    /**
     * Waku `distDir`, relative to `rootDir`. A custom one must be
     * gitignored (or in `memo.exclude`) so the build output stays out of
     * the hash that decides a rebuild.
     * @default "dist"
     */
    distDir?: string;
    /** Waku `basePath`. @default "/" */
    basePath?: string;
  };
}

/**
 * A [Waku](https://waku.gg) application on bunny.net, with no container. A
 * pull zone serves the site: the client directory (`/assets/*`, `public/`
 * files, statically rendered pages) comes from a storage zone, and every
 * other path renders on demand in a middleware `Bunny.Scripting.EdgeScript`
 * on that pull zone, billed per request.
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
 * ### Creating Waku sites
 * **Example:** Server-rendered Waku app
 * ```typescript
 * const site = yield* Bunny.Website.Waku("Web", {
 *   rootDir: "./app",
 * });
 * // site.url → "https://<name>.b-cdn.net"
 * ```
 *
 * **Example:** Server environment
 * ```typescript
 * const apiKey = yield* Config.redacted("API_KEY");
 * const site = yield* Bunny.Website.Waku("Web", {
 *   // API_BASE becomes a script variable, API_KEY a script secret
 *   env: { API_BASE: "https://api.example.com", API_KEY: apiKey },
 * });
 * ```
 *
 * ### Config overrides
 * **Example:** Custom source directory
 * ```typescript
 * const site = yield* Bunny.Website.Waku("Web", {
 *   waku: { srcDir: "app" },
 * });
 * ```
 *
 * ### Custom domains
 * **Example:** A hostname in a bunny.net DNS zone
 * ```typescript
 * const site = yield* Bunny.Website.Waku("Web", {
 *   domain: { name: "www.example.com", dns: Bunny.DNS.Adapter() },
 * });
 * ```
 *
 * @resource
 * @product Website
 */
export const Waku = (id: string, props: WakuProps = {}) =>
  makeFrameworkSite(id, props, {
    name: "Waku",
    framework: "@alchemy.run/frontend-frameworks/waku",
    target: "@alchemy.run/frontend-frameworks/waku/bunny",
    options: props.waku !== undefined ? { waku: props.waku } : undefined,
  }).pipe(Namespace.push(id));
