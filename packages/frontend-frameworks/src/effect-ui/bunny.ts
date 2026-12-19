/**
 * `@alchemy.run/frontend-frameworks/effect-ui/bunny` — the bunny.net deploy
 * target for the Effect UI integration (`Bunny.Website.EffectUI`).
 *
 * It reuses the Node target's build. A build with a server handler gets an
 * Edge Scripting middleware entry (`serve-bunny.mjs`, one bundled module)
 * in place of the listening Node program; the pull zone serves the client
 * directory from its storage zone. `HtmlServerVite` prerenders `/about` to
 * `about.html`, which a storage zone cannot serve at `/about`: the shared
 * finishing pass copies it to `about/index.html`, for server and
 * assets-only builds alike.
 */
import { makeBunnyTarget } from "../core/BunnyServe.ts";
import type { EffectUITargetConfig } from "./EffectUI.ts";
import { makeNodeTarget } from "./node.ts";

export const target = (config?: EffectUITargetConfig) => makeBunnyTarget(makeNodeTarget(config));
export default target;
