import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { hyperdriveRoutes } from "./routes.ts";

/** `WriteHyperdrive` on a token the deploy mints, granted `Hyperdrive Write` only. */
export default class HyperdriveWriteWorker extends Cloudflare.Worker<HyperdriveWriteWorker>()(
  "HyperdriveWriteWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    const client = yield* Cloudflare.Hyperdrive.WriteHyperdrive();
    return { fetch: hyperdriveRoutes(client, client) };
  }).pipe(Effect.provide(Cloudflare.Hyperdrive.WriteHyperdriveHttp)),
) {}
