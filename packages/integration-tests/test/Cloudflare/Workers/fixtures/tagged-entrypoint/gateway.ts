import * as Cloudflare from "@alchemy.run/cloudflare";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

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

/**
 * An entrypoint its host Worker lists and implements with a Layer but never
 * yields: listing it is what exports it.
 */
export class Echo extends Cloudflare.WorkerEntrypoint<
  Echo,
  { echo: (text: string) => Effect.Effect<string> }
>()("Echo") {}

/**
 * An entrypoint that declares its props: callers must pass a `tenant`, and
 * `Scoped.props` reads it back typed.
 */
export class Scoped extends Cloudflare.WorkerEntrypoint<
  Scoped,
  { tenant: () => Effect.Effect<string> }
>()("Scoped", {
  props: Schema.Struct({ tenant: Schema.String }),
}) {}
