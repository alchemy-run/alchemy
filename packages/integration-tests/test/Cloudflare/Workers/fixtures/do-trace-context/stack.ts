import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import TraceHostLive, { TraceHost } from "./host.ts";
import TracedCaller from "./traced-caller.ts";
import UntracedCaller from "./untraced-caller.ts";

export default Alchemy.Stack(
  "DurableObjectTraceContext",
  {
    state: Cloudflare.state(),
    providers: Cloudflare.providers(),
  },
  Effect.gen(function* () {
    yield* TraceHost;
    const traced = yield* TracedCaller;
    const untraced = yield* UntracedCaller;
    return {
      tracedUrl: traced.url.as<string>(),
      untracedUrl: untraced.url.as<string>(),
    };
  }).pipe(Effect.provide(TraceHostLive)),
);
