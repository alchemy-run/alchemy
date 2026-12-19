/**
 * `@alchemy.run/frontend-frameworks/sveltekit/bunny` — the bunny.net Edge
 * Scripting deploy target for the SvelteKit integration
 * (`Bunny.Website.SvelteKit`).
 *
 * It reuses the Node target's build (kit's Vite build in a child process,
 * the in-memory Node adapter, the rolldown re-bundle of kit's server), then
 * swaps the listening Node program for an Edge Scripting middleware entry
 * (`serve-bunny.mjs`, one bundled module) that calls kit's Fetch handler.
 * The pull zone serves the client directory from its storage zone, so the
 * entry carries no static file server. Kit writes a prerendered `/about`
 * to `about.html`, which a storage zone cannot serve at `/about`: the
 * shared finishing pass copies it to `about/index.html`.
 */
import { makeBunnyTarget } from "../core/BunnyServe.ts";
import { makeNodeTarget, type SvelteKitNodeTargetConfig } from "./node.ts";

export const target = (config?: SvelteKitNodeTargetConfig) =>
  makeBunnyTarget(makeNodeTarget(config), { immutableDirectory: "_app/immutable" });
export default target;
