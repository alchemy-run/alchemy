import * as Namespace from "alchemy/Namespace";
import { resolveAstroOutput } from "alchemy/Website/AstroOutput";
import * as Effect from "effect/Effect";
import {
  makeFrameworkSite,
  staticConfigFromAssets,
  type FrameworkSiteProps,
} from "./FrameworkSite.ts";

export interface AstroProps extends FrameworkSiteProps {
  /**
   * Serializable Astro config merged OVER the project's own
   * `astro.config.*` (which loads natively). `adapter` is owned by the
   * bunny.net deploy target and may not be set here.
   */
  astro?: {
    /** The full URL the site deploys to (`Astro.site`). */
    site?: string;
    /** Base path the site deploys under. */
    base?: string;
    /**
     * Astro output target. `"server"` renders pages on demand on an Edge
     * Script; `"static"` prerenders every page at build time and deploys
     * assets-only (no Edge Script).
     * @default the config file's `output`, else `"server"`
     */
    output?: "server" | "static";
    /** Source directory, relative to `rootDir`. @default "./src" */
    srcDir?: string;
    /** Public (static passthrough) directory. @default "./public" */
    publicDir?: string;
    /** Build output directory. @default "./dist" */
    outDir?: string;
    /** Trailing-slash handling for routes. */
    trailingSlash?: "always" | "never" | "ignore";
  };
}

/**
 * An [Astro](https://astro.build) application on bunny.net, with no
 * container. A pull zone serves the site: the client directory
 * (`/_astro/*`, `public/` files, prerendered pages) comes from a storage
 * zone, and every other path renders on demand in a middleware
 * `Bunny.Scripting.EdgeScript` on that pull zone, billed per request.
 *
 * A fully static site (`output: "static"`) creates no Edge Script. A
 * redeploy uploads only the files that changed, deletes the ones that are
 * gone and purges them from the pull zone.
 *
 * `@alchemy.run/frontend-frameworks` must be installed in your project, and
 * your `astro.config.*` must not declare an adapter. The server build is
 * one bundled file: it must stay under bunny.net's 10 MB script limit and
 * start within 500 ms, and it runs on Deno's Node compatibility layer, so
 * a dependency with a native addon (`sharp`) does not load. During
 * `alchemy dev` the site is Astro's own dev server and no bunny.net
 * resources are created.
 *
 * ### Creating Astro sites
 * **Example:** Server-rendered Astro app
 * ```typescript
 * const site = yield* Bunny.Website.Astro("Web", {
 *   rootDir: "./app",
 * });
 * // site.url → "https://<name>.b-cdn.net"
 * ```
 *
 * **Example:** Server environment
 * ```typescript
 * const apiKey = yield* Config.redacted("API_KEY");
 * const site = yield* Bunny.Website.Astro("Web", {
 *   // API_BASE becomes a script variable, API_KEY a script secret
 *   env: { API_BASE: "https://api.example.com", API_KEY: apiKey },
 * });
 * ```
 *
 * ### Static sites
 * **Example:** Fully static Astro site with a 404 page
 * ```typescript
 * const site = yield* Bunny.Website.Astro("Docs", {
 *   rootDir: "./docs",
 *   astro: { output: "static" },
 *   assets: { notFoundHandling: "404-page" },
 * });
 * ```
 *
 * ### Custom domains
 * **Example:** A hostname in a bunny.net DNS zone
 * ```typescript
 * const site = yield* Bunny.Website.Astro("Web", {
 *   domain: { name: "www.example.com", dns: Bunny.DNS.Adapter() },
 * });
 * ```
 *
 * @resource
 * @product Website
 */
export const Astro = (id: string, props: AstroProps = {}) =>
  resolveAstroOutput({ rootDir: props.rootDir, output: props.astro?.output }).pipe(
    Effect.flatMap((output) =>
      makeFrameworkSite(id, props, {
        name: "Astro",
        framework: "@alchemy.run/frontend-frameworks/astro",
        target: "@alchemy.run/frontend-frameworks/astro/bunny",
        options: { astro: { ...props.astro, output } },
        static: output === "static" ? staticConfigFromAssets(props.assets) : undefined,
        immutableDirectory: "_astro",
      }),
    ),
    Namespace.push(id),
  );
