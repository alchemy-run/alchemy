import * as Namespace from "alchemy/Namespace";
import {
  makeFrameworkSite,
  staticConfigFromAssets,
  type FrameworkSiteProps,
} from "./FrameworkSite.ts";

export interface ViteProps extends FrameworkSiteProps {
  /**
   * Serializable Vite config merged OVER the project's own `vite.config.*`.
   */
  vite?: {
    /** Build output directory. @default "dist" */
    outDir?: string;
    /** Public base path. @default "/" */
    base?: string;
  };
}

/**
 * A plain [Vite](https://vite.dev) application on bunny.net: the
 * `vite build` output is uploaded to a storage zone and served by a pull
 * zone. No Edge Script, no container and no server run: for client-only
 * projects (React, Vue or Solid single-page apps, `index.html` multi-page
 * apps) whose whole output is static files.
 *
 * Browsers keep the content-hashed files under `assets/` for a year and
 * revalidate everything else; the edge keeps every file until a deploy
 * purges it. A redeploy uploads only the files that changed, deletes the
 * ones that are gone and purges them. A path that matches no file gets the
 * index page with status 200, so client-side routes deep-link.
 *
 * During `alchemy dev` the site is Vite's own dev server and no bunny.net
 * resources are created. `@alchemy.run/frontend-frameworks` must be
 * installed in your project.
 *
 * ### Creating Vite sites
 * **Example:** Single-page app
 * ```typescript
 * const site = yield* Bunny.Website.Vite("Web", {
 *   rootDir: "./app",
 * });
 * // site.url → "https://<name>.b-cdn.net"
 * ```
 *
 * **Example:** Build-time environment
 * ```typescript
 * const site = yield* Bunny.Website.Vite("Web", {
 *   env: { VITE_API_URL: "https://api.example.com" },
 * });
 * ```
 *
 * ### Multi-page sites
 * **Example:** Per-route HTML pages with a 404 page
 * ```typescript
 * const site = yield* Bunny.Website.Vite("Docs", {
 *   assets: { notFoundHandling: "404-page" },
 * });
 * ```
 *
 * ### Custom domains
 * **Example:** A hostname in a bunny.net DNS zone
 * ```typescript
 * const site = yield* Bunny.Website.Vite("Web", {
 *   domain: { name: "www.example.com", dns: Bunny.DNS.Adapter() },
 * });
 * ```
 *
 * ### Build configuration
 * **Example:** Custom output directory and base path
 * ```typescript
 * const site = yield* Bunny.Website.Vite("Docs", {
 *   vite: { outDir: "build", base: "/docs/" },
 * });
 * ```
 *
 * @resource
 * @product Website
 */
export const Vite = (id: string, props: ViteProps = {}) =>
  makeFrameworkSite(id, props, {
    name: "Vite",
    framework: "@alchemy.run/frontend-frameworks/vite",
    // Assets-only: the Node target's build, of which only the client
    // directory is uploaded.
    target: "@alchemy.run/frontend-frameworks/vite/node",
    options: {
      ...(props.vite !== undefined ? { vite: props.vite } : {}),
      notFoundHandling: "spa",
      htmlHandling: props.assets?.htmlHandling,
    },
    static: staticConfigFromAssets(props.assets, {
      notFoundHandling: "single-page-application",
    }),
    immutableDirectory: "assets",
  }).pipe(Namespace.push(id));
