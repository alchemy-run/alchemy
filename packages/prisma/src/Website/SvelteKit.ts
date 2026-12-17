import * as Namespace from "alchemy/Namespace";
import { makeFrameworkSite, type FrameworkSiteProps } from "./FrameworkSite.ts";

/** Configuration for a Prisma SvelteKit website. */
export interface SvelteKitProps extends FrameworkSiteProps {
  /** Serializable SvelteKit v3 plugin configuration. The Node target owns adapter. */
  kit?: Record<string, unknown>;
  /**
   * Source maps for the server bundle, chained through the maps kit's
   * server build writes so stack frames resolve to your `src/`. `true`
   * adds a `//# sourceMappingURL` comment, which Node follows with
   * `--enable-source-maps`; `"hidden"` leaves it out, for an error tracker
   * you upload the maps to.
   * @default false
   */
  sourcemap?: boolean | "hidden";
}

/**
 * SvelteKit SSR and prerendered assets on Prisma Compute. The Node target injects the adapter. For Kit v3, pass configuration through kit rather than a svelte.config.js file.
 *
 * Native framework development and HMR run without Prisma cloud resources.
 * Apply `Alchemy.remote()` to use the live Compute deployment during dev.
 * Packaging requires the optional `@vercel/nft` peer dependency.
 *
 * ### Creating a Website
 * **Example:** SvelteKit application
 * ```typescript
 * const site = yield* Prisma.Website.SvelteKit("Web", {
 *   rootDir: "./app",
 * });
 * ```
 *
 * ### Deployment Configuration
 * **Example:** Existing project and custom hostname
 * ```typescript
 * const site = yield* Prisma.Website.SvelteKit("Web", {
 *   project,
 *   domain: "www.example.com",
 *   env: { API_BASE: "https://api.example.com" },
 *   compute: { destroyOldDeployment: true },
 * });
 * ```
 *
 * @resource
 * @product Website
 */
export const SvelteKit = (id: string, props: SvelteKitProps = {}) =>
  makeFrameworkSite(id, props, {
    framework: "@alchemy.run/frontend-frameworks/sveltekit",
    target: "@alchemy.run/frontend-frameworks/sveltekit/node",
    options: { kit: props.kit, sourcemap: props.sourcemap },
  }).pipe(Namespace.push(id));
