/**
 * `@alchemy.run/frontend-frameworks/foldkit/bunny` — the bunny.net deploy
 * target for the Foldkit integration (`Bunny.Website.Foldkit`).
 *
 * It reuses the Node target's build. A build with a server handler (SSR or
 * hybrid) gets an Edge Scripting middleware entry (`serve-bunny.mjs`, one
 * bundled module) in place of the listening Node program; the pull zone
 * serves the client directory, prerendered pages included, from its storage
 * zone. A browser-only or fully prerendered build is deployed assets-only
 * and its entry is not used.
 */
import { makeBunnyTarget } from "../core/BunnyServe.ts";
import type { FoldkitTargetConfig } from "./Foldkit.ts";
import { makeNodeTarget } from "./node.ts";

export const target = (config?: FoldkitTargetConfig) =>
  makeBunnyTarget(makeNodeTarget(config), { immutableDirectory: "assets" });
export default target;
