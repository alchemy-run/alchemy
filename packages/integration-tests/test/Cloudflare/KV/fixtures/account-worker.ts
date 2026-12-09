import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { accountRoutes } from "./account-routes.ts";

/**
 * A Worker with `WriteStorage` on a token the deploy mints, granted
 * `Workers KV Storage Write` only. Routes: see {@link accountRoutes}.
 */
export default class KVAccountWorker extends Cloudflare.Worker<KVAccountWorker>()(
  "KVAccountWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    const write = yield* Cloudflare.KV.WriteStorage();
    return { fetch: accountRoutes({ write }) };
  }).pipe(Effect.provide(Cloudflare.KV.WriteStorageHttp)),
) {}
