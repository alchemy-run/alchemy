import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { scriptRoutes } from "./routes.ts";

/** `WriteScripts` on a token the deploy mints, granted `Workers Scripts Write` only. */
export default class ScriptsWriteWorker extends Cloudflare.Worker<ScriptsWriteWorker>()(
  "ScriptsWriteWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    const write = yield* Cloudflare.Workers.WriteScripts();
    return { fetch: scriptRoutes(write, write) };
  }).pipe(Effect.provide(Cloudflare.Workers.WriteScriptsHttp)),
) {}
