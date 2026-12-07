import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { callInSpan } from "./call.ts";
import { TraceHost } from "./host.ts";
import { Traced } from "./object.ts";

/** Binds the host's class with `traceContext: true`. */
export default class TracedCaller extends Cloudflare.Worker<TracedCaller>()(
  "TracedCaller",
  { main: import.meta.url },
  Effect.gen(function* () {
    const traced = yield* Traced.from(TraceHost, { traceContext: true });
    return { fetch: callInSpan(traced) };
  }),
) {}
