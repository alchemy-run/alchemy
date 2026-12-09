import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { streamRoutes } from "./routes.ts";

/** `WriteStream` on a token the deploy mints, granted `Stream Write` only. */
export default class StreamWriteWorker extends Cloudflare.Worker<StreamWriteWorker>()(
  "StreamWriteWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    const write = yield* Cloudflare.Stream.WriteStream();
    return { fetch: streamRoutes(write, write) };
  }).pipe(Effect.provide(Cloudflare.Stream.WriteStreamHttp)),
) {}
