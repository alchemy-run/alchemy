import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { accountRoutes } from "./account-routes.ts";

/**
 * A Worker with `WriteWorkersR2Storage` on a token the deploy mints, granted
 * `Workers R2 Storage Write` only. Routes: see {@link accountRoutes}.
 */
export default class R2AccountWorker extends Cloudflare.Worker<R2AccountWorker>()(
  "R2AccountWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    return { fetch: accountRoutes({ write: yield* Cloudflare.R2.WriteWorkersR2Storage() }) };
  }).pipe(Effect.provide(Cloudflare.R2.WriteWorkersR2StorageHttp)),
) {}
