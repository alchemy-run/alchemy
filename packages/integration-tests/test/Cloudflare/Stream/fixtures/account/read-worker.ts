import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { streamRoutes } from "./routes.ts";

/** `ReadStreamMetadata` on a token the deploy mints, granted `Stream Metadata Read` only. */
export default class StreamReadWorker extends Cloudflare.Worker<StreamReadWorker>()(
  "StreamReadWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    return { fetch: streamRoutes(yield* Cloudflare.Stream.ReadStreamMetadata()) };
  }).pipe(Effect.provide(Cloudflare.Stream.ReadStreamMetadataHttp)),
) {}
