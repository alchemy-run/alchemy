import * as Namespace from "alchemy/Namespace";
import {
  makeFrameworkSite,
  staticConfigFromAssets,
  type FrameworkSiteProps,
} from "./FrameworkSite.ts";
import type { ViteProps } from "./Vite.ts";

export interface EffectUIProps extends FrameworkSiteProps {
  /**
   * Serializable Vite config merged OVER the project's own `vite.config.*`.
   */
  vite?: ViteProps["vite"];
  /**
   * What the build deploys. Omitted: a browser-only app (no Edge Script;
   * a path that matches no file gets the index page, so client-side routes
   * deep-link). `"static"`: prerendered pages only, no Edge Script.
   * `"server"`: the build's server handler renders pages in an Edge Script
   * beside any prerendered ones. The build fails when it does not match.
   * @default browser-only
   */
  output?: "server" | "static";
}

/**
 * An [Effect UI](https://ui.effect.website) application on
 * bunny.net, with no container. A pull zone serves the site from a storage
 * zone. A browser-only or prerendered build is assets-only; with
 * `output: "server"` the pages `HtmlServerVite` did not prerender render in
 * a middleware `Bunny.Scripting.EdgeScript` on that pull zone, billed per
 * request.
 *
 * `HtmlServerVite` prerenders `/about` to `about.html`. A storage zone
 * serves a directory's `index.html` at `/about` but not `about.html`, so
 * the deploy stores each such page at `about/index.html` as well. Browsers
 * keep the content-hashed files under `assets/` for a year. A redeploy
 * uploads only the files that changed, deletes the ones that are gone and
 * purges them from the pull zone.
 *
 * `@alchemy.run/frontend-frameworks` must be installed in your project. A
 * server build is one bundled file: it must stay under bunny.net's 10 MB
 * script limit and start within 500 ms. During `alchemy dev` the site is
 * the project's own Vite dev server and no bunny.net resources are created.
 *
 * ### Creating Effect UI sites
 * **Example:** Browser-only app
 * ```typescript
 * const site = yield* Bunny.Website.EffectUI("Web", {
 *   rootDir: "./app",
 * });
 * // site.url → "https://<name>.b-cdn.net"
 * ```
 *
 * ### Prerendered sites
 * **Example:** Prerendered pages with the app's own 404 page
 * ```typescript
 * const site = yield* Bunny.Website.EffectUI("Web", {
 *   output: "static",
 *   assets: { notFoundHandling: "404-page" },
 * });
 * ```
 *
 * ### Server rendering
 * **Example:** Pages rendered in an Edge Script
 * ```typescript
 * const site = yield* Bunny.Website.EffectUI("Web", {
 *   // `serverOutDir` on HtmlServerVite.plugin produces the server handler
 *   output: "server",
 *   env: { API_BASE: "https://api.example.com" },
 * });
 * ```
 *
 * ### Custom domains
 * **Example:** A hostname in a bunny.net DNS zone
 * ```typescript
 * const site = yield* Bunny.Website.EffectUI("Web", {
 *   domain: { name: "www.example.com", dns: Bunny.DNS.Adapter() },
 * });
 * ```
 *
 * @resource
 * @product Website
 */
export const EffectUI = (id: string, props: EffectUIProps = {}) => {
  const handling = props.assets?.notFoundHandling;
  return makeFrameworkSite(id, props, {
    name: "Effect UI",
    framework: "@alchemy.run/frontend-frameworks/effect-ui",
    target: "@alchemy.run/frontend-frameworks/effect-ui/bunny",
    options: {
      vite: props.vite,
      output: props.output ?? "spa",
      notFoundHandling: handling === "single-page-application" ? "spa" : handling,
      htmlHandling: props.assets?.htmlHandling,
    },
    // Browser-only and prerendered builds are assets-only. A browser-only
    // app routes on the client, so the index page answers misses unless
    // the app asks otherwise.
    static:
      props.output === "server"
        ? undefined
        : staticConfigFromAssets(
            props.assets,
            props.output === undefined ? { notFoundHandling: "single-page-application" } : {},
          ),
    immutableDirectory: "assets",
  }).pipe(Namespace.push(id));
};
