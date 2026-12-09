import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { accountRoutes } from "./account-routes.ts";

/**
 * A Worker with `WriteQueues` on a token the deploy mints, granted
 * `Queues Write` only. Routes: see {@link accountRoutes}.
 */
export default class QueuesAccountWorker extends Cloudflare.Worker<QueuesAccountWorker>()(
  "QueuesAccountWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    const write = yield* Cloudflare.Queues.WriteQueues();
    return { fetch: accountRoutes({ write }) };
  }).pipe(Effect.provide(Cloudflare.Queues.WriteQueuesHttp)),
) {}
