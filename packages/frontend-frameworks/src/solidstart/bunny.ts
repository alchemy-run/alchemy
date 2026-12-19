/**
 * `@alchemy.run/frontend-frameworks/solidstart/bunny` — the bunny.net Edge
 * Scripting deploy target for the SolidStart integration (`Bunny.Website.SolidStart`).
 *
 * It reuses the Node target's build, then swaps the listening Node program
 * for an Edge Scripting middleware entry (`serve-bunny.mjs`, one bundled
 * module) that calls Nitro's Node listener through `srvx/node`. The pull zone serves the client directory from
 * its storage zone, so the entry carries no static file server.
 */
import { makeBunnyTarget } from "../core/BunnyServe.ts";
import { makeNodeTarget } from "./node.ts";

export const target = (config?: Parameters<typeof makeNodeTarget>[0]) =>
  makeBunnyTarget(makeNodeTarget(config), { immutableDirectory: "_build/assets" });
export default target;
