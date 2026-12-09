import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { accountRoutes } from "./account-routes.ts";

/**
 * A Worker with `WriteVectorize` on a token the deploy mints, granted
 * `Vectorize Write` only. Routes: see {@link accountRoutes}.
 */
export default class VectorizeAccountWorker extends Cloudflare.Worker<VectorizeAccountWorker>()(
  "VectorizeAccountWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    const write = yield* Cloudflare.Vectorize.WriteVectorize();
    return { fetch: accountRoutes({ write }) };
  }).pipe(Effect.provide(Cloudflare.Vectorize.WriteVectorizeHttp)),
) {}
