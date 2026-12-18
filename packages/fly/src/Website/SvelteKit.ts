import { frameworkSite, type FrameworkSiteProps } from "./FrameworkSite.ts";

/** The framework-integration package that drives the SvelteKit build. */
export const SVELTEKIT_FRAMEWORK_SPECIFIER = "@alchemy.run/frontend-frameworks/sveltekit";

/** The Node container deploy target for the SvelteKit build. */
export const SVELTEKIT_NODE_TARGET_SPECIFIER = "@alchemy.run/frontend-frameworks/sveltekit/node";

export interface SvelteKitProps extends FrameworkSiteProps {
  /**
   * SvelteKit configuration passed to the `sveltekit(config)` Vite plugin.
   * The `adapter` field is injected by the Node deploy target and may not
   * be set here. Must be JSON-serializable.
   */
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
 * Deploy a SvelteKit application to Fly: kit's SSR server on a Machine,
 * static assets baked into the image, served assets-first then the
 * framework handler.
 *
 *
 * ### Creating SvelteKit Sites
 * **Example:** Basic SvelteKit App
 * ```typescript
 * const site = yield* Fly.Website.SvelteKit("Web", {
 *   rootDir: "./app",
 * });
 * ```
 *
 * **Example:** Custom Domain
 * ```typescript
 * const site = yield* Fly.Website.SvelteKit("Web", {
 *   rootDir: "./app",
 *   domain: "app.example.com",
 * });
 * ```
 *
 * @resource
 * @product Website
 */
export const SvelteKit = (id: string, props: SvelteKitProps = {}) => {
  const adapter =
    props.assets?.notFoundHandling !== undefined
      ? { notFoundHandling: props.assets.notFoundHandling }
      : undefined;
  return frameworkSite(id, props, {
    name: "SvelteKit",
    framework: SVELTEKIT_FRAMEWORK_SPECIFIER,
    target: SVELTEKIT_NODE_TARGET_SPECIFIER,
    options:
      props.kit === undefined && props.sourcemap === undefined && adapter === undefined
        ? undefined
        : {
            ...(props.kit !== undefined ? { kit: props.kit } : undefined),
            ...(props.sourcemap !== undefined ? { sourcemap: props.sourcemap } : undefined),
            ...(adapter !== undefined ? { adapter } : undefined),
          },
  });
};
