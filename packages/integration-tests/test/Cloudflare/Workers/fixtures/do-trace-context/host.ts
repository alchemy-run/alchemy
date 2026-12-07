import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { Traced, TracedLive } from "./object.ts";

/** Effect-native Worker that hosts `Traced` for the callers in other scripts. */
export class TraceHost extends Cloudflare.Worker<TraceHost, {}, Traced>()("TraceHost") {}

export default TraceHost.make(
  { main: import.meta.url },
  Effect.gen(function* () {
    yield* Traced;
    return {
      fetch: Effect.succeed(HttpServerResponse.text("ok")),
    };
  }).pipe(Effect.provide(TracedLive)),
);
