import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { scriptRoutes } from "./routes.ts";

/** `ReadScripts` on a token the deploy mints, granted `Workers Scripts Read` only. */
export default class ScriptsReadWorker extends Cloudflare.Worker<ScriptsReadWorker>()(
  "ScriptsReadWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    return { fetch: scriptRoutes(yield* Cloudflare.Workers.ReadScripts()) };
  }).pipe(Effect.provide(Cloudflare.Workers.ReadScriptsHttp)),
) {}
