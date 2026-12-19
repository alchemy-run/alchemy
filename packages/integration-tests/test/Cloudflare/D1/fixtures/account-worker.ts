import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { accountRoutes } from "./account-routes.ts";

/**
 * A Worker with `WriteD1` on a token the deploy mints, granted `D1 Write`
 * only. Routes: see {@link accountRoutes}.
 */
export default class D1AccountWorker extends Cloudflare.Worker<D1AccountWorker>()(
  "D1AccountWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    const write = yield* Cloudflare.D1.WriteD1();
    return { fetch: accountRoutes({ write }) };
  }).pipe(Effect.provide(Cloudflare.D1.WriteD1Http)),
) {}
