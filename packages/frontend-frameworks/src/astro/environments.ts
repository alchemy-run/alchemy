/**
 * Astro's node-side server environments. They must be kept away from any
 * deploy target's worker treatment (unenv polyfills, workerd resolve
 * conditions, dependency pre-bundling) and they never contribute worker
 * modules to the build output: `astro` is a dev-only tooling helper;
 * `astroImageService` is the Node bundle of the image service that Astro
 * builds into `dist/server/.prerender/image-service/` to generate optimized
 * images for prerendered pages; `prerender` builds to
 * `dist/server/.prerender/`. Once prerendering completes, Astro deletes
 * `.prerender/` together with the image-service bundle inside it, so neither
 * output exists by the time the build output is collected.
 *
 * Platform-neutral: this is a fact about Astro's own environment topology,
 * shared by the framework core (the collector's `skipEnvironments`) and by
 * target modules (e.g. the cloudflare vite plugin's `skipEnvironments`).
 */
export const NODE_ENVIRONMENTS = ["astro", "astroImageService", "prerender"] as const;
