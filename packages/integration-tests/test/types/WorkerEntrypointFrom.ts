import * as Cloudflare from "@alchemy.run/cloudflare";
import type * as Effect from "effect/Effect";

class Gateway extends Cloudflare.WorkerEntrypoint<
  Gateway,
  { greet: (name: string) => Effect.Effect<string> }
>()("Gateway") {}

class Other extends Cloudflare.WorkerEntrypoint<Other, { ping: () => Effect.Effect<string> }>()(
  "Other",
) {}

class Host extends Cloudflare.Worker<Host, {}, { entrypoints: Gateway }>()("Host") {}

// A Worker that lists the entrypoint can be bound, and the client is typed.
export const _client: Effect.Effect<
  { greet: (name: string) => Effect.Effect<string> },
  never,
  unknown
> = Gateway.from(Host);

// @ts-expect-error `Host` does not list `Other` among its entrypoints.
export const _unlisted = Other.from(Host);

class Misfiled extends Cloudflare.Worker<Misfiled, {}, { objects: Gateway }>()("Misfiled") {}

// @ts-expect-error an entrypoint listed under `objects` is not an entrypoint of the Worker.
export const _misfiled = Gateway.from(Misfiled);
