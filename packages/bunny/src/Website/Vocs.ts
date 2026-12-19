import * as Namespace from "alchemy/Namespace";
import {
  makeFrameworkSite,
  staticConfigFromAssets,
  type FrameworkSiteProps,
} from "./FrameworkSite.ts";

export interface VocsProps extends FrameworkSiteProps {
  /**
   * Build output directory, relative to `rootDir`.
   * @default "dist"
   */
  outDir?: string;
}

/**
 * A [Vocs](https://vocs.dev) documentation site on bunny.net: the
 * prerendered pages are uploaded to a storage zone and served by a pull
 * zone. No Edge Script, no container and no server run.
 *
 * Your `vocs.config.*` must set `renderStrategy: "full-static"`, so the
 * build prerenders every page; the deploy fails with that instruction
 * otherwise. Vocs' default strategy renders pages on request, and its
 * server does not fit bunny.net's function runtime: as the one bundled
 * file an Edge Script is, it measures 26 MB minified against a 10 MB
 * limit.
 *
 * Browsers keep the content-hashed files under `assets/` for a year and
 * revalidate everything else; the edge keeps every file until a deploy
 * purges it. A path that matches no page gets Vocs' `404.html` with status
 * 404. A redeploy uploads only the files that changed, deletes the ones
 * that are gone and purges them.
 *
 * During `alchemy dev` the site is Vocs' own dev server and no bunny.net
 * resources are created. `@alchemy.run/frontend-frameworks` must be
 * installed in your project.
 *
 * ### Creating Vocs sites
 * **Example:** Documentation site
 * ```typescript
 * // vocs.config.ts: defineConfig({ renderStrategy: "full-static", ... })
 * const docs = yield* Bunny.Website.Vocs("Docs", {
 *   rootDir: "./docs",
 * });
 * // docs.url → "https://<name>.b-cdn.net"
 * ```
 *
 * **Example:** Custom output directory
 * ```typescript
 * const docs = yield* Bunny.Website.Vocs("Docs", {
 *   outDir: "build",
 * });
 * ```
 *
 * ### Custom domains
 * **Example:** A hostname in a bunny.net DNS zone
 * ```typescript
 * const docs = yield* Bunny.Website.Vocs("Docs", {
 *   domain: { name: "docs.example.com", dns: Bunny.DNS.Adapter() },
 * });
 * ```
 *
 * @resource
 * @product Website
 */
export const Vocs = (id: string, props: VocsProps = {}) =>
  makeFrameworkSite(id, props, {
    name: "Vocs",
    // The framework module and the deploy target are one module: its
    // `make` builds through the bunny.net target.
    framework: "@alchemy.run/frontend-frameworks/vocs/bunny",
    target: "@alchemy.run/frontend-frameworks/vocs/bunny",
    // Vocs's Vite dev server exhausts memory under Bun.
    runtime: "node",
    options: props.outDir !== undefined ? { outDir: props.outDir } : undefined,
    // Assets-only: a full-static build writes every page and a `404.html`.
    static: staticConfigFromAssets(props.assets, { notFoundHandling: "404-page" }),
    immutableDirectory: "assets",
  }).pipe(Namespace.push(id));
