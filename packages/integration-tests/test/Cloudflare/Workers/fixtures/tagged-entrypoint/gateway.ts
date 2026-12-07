import * as Cloudflare from "@alchemy.run/cloudflare";
import type * as Effect from "effect/Effect";

/**
 * A named entrypoint declared without its implementation. The host Worker
 * provides `GatewayLive` (see `host.ts`), so a Worker that binds the
 * entrypoint imports only this class.
 */
export class Gateway extends Cloudflare.WorkerEntrypoint<
  Gateway,
  {
    greet: (name: string) => Effect.Effect<string>;
    getProps: () => Effect.Effect<Record<string, unknown>>;
    count: () => Effect.Effect<number>;
  }
>()("Gateway") {}
