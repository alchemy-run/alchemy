import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { callInSpan } from "./call.ts";
import { TraceHost } from "./host.ts";
import { Traced } from "./object.ts";

/** Binds the host's class with the default options. */
export default class UntracedCaller extends Cloudflare.Worker<UntracedCaller>()(
  "UntracedCaller",
  { main: import.meta.url },
  Effect.gen(function* () {
    const traced = yield* Traced.from(TraceHost);
    return { fetch: callInSpan(traced) };
  }),
) {}
