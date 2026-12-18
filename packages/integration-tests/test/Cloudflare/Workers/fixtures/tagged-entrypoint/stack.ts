import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import GatewayCaller from "./caller.ts";
import GatewayHostLive, { GatewayHost } from "./host.ts";

/**
 * `GatewayHost` exports the named entrypoints `Gateway` (implemented by a
 * Layer) and `Admin`; `GatewayCaller` binds both with `.from(GatewayHost)`.
 */
export default Alchemy.Stack(
  "TaggedEntrypointStack",
  {
    providers: Cloudflare.providers(),
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    const host = yield* GatewayHost;
    const caller = yield* GatewayCaller;
    return {
      hostUrl: host.url.as<string>(),
      callerUrl: caller.url.as<string>(),
    };
  }).pipe(Effect.provide(GatewayHostLive)),
);
