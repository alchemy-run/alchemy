/**
 * `@alchemy.run/frontend-frameworks/react-router/bunny` — the bunny.net Edge
 * Scripting deploy target for the React Router v7 integration
 * (`Bunny.Website.ReactRouter`).
 *
 * It reuses the Node target's build (React Router's Vite build in a child
 * process, the `ServerBuild` manifest wrapped with `createRequestHandler`),
 * then swaps the listening Node program for an Edge Scripting middleware
 * entry (`serve-bunny.mjs`, one bundled module) that calls that Fetch
 * handler. The pull zone serves the client directory from its storage
 * zone, so the entry carries no static file server.
 */
import { makeBunnyTarget } from "../core/BunnyServe.ts";
import { makeNodeTarget, type ReactRouterNodeTargetConfig } from "./node.ts";

export const target = (config?: ReactRouterNodeTargetConfig) =>
  makeBunnyTarget(makeNodeTarget(config), { immutableDirectory: "assets" });
export default target;
