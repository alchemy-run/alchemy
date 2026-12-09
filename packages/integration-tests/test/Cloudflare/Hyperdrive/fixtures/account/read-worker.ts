import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { hyperdriveRoutes } from "./routes.ts";

/** `ReadHyperdrive` on a token the deploy mints, granted `Hyperdrive Read` only. */
export default class HyperdriveReadWorker extends Cloudflare.Worker<HyperdriveReadWorker>()(
  "HyperdriveReadWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    const client = yield* Cloudflare.Hyperdrive.ReadHyperdrive();
    return { fetch: hyperdriveRoutes(client) };
  }).pipe(Effect.provide(Cloudflare.Hyperdrive.ReadHyperdriveHttp)),
) {}
