import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { accountRoutes } from "./account-routes.ts";

/**
 * A Worker with `WriteScripts` on a token the deploy mints, granted
 * `Workers Scripts Write` only. Routes: see {@link accountRoutes}.
 */
export default class WfpAccountWorker extends Cloudflare.Worker<WfpAccountWorker>()(
  "WfpAccountWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    return {
      fetch: accountRoutes(yield* Cloudflare.WorkersForPlatforms.WriteScripts()),
    };
  }).pipe(Effect.provide(Cloudflare.WorkersForPlatforms.WriteScriptsHttp)),
) {}
