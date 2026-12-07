import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

class Gateway extends Cloudflare.WorkerEntrypoint<
  Gateway,
  { greet: (name: string) => Effect.Effect<string> }
>()("Gateway") {}

class Other extends Cloudflare.WorkerEntrypoint<Other, { ping: () => Effect.Effect<string> }>()(
  "Other",
) {}

class Host extends Cloudflare.Worker<Host>()("Host", { entrypoints: [Gateway] }) {}

// A Worker that lists the entrypoint can be bound, and the client is typed.
export const _client: Effect.Effect<
  { greet: (name: string) => Effect.Effect<string> },
  never,
  unknown
> = Gateway.from(Host);

// A Durable Object yields an entrypoint, and its Layer is left to the Worker.
export class Uses extends Cloudflare.DurableObject<Uses>()(
  "Uses",
  Effect.gen(function* () {
    const gateway = yield* Gateway;
    return Effect.succeed({ greet: () => gateway.greet("object") });
  }),
) {}

// @ts-expect-error `Host` does not list `Other` among its entrypoints.
export const _unlisted = Other.from(Host);

class Misfiled extends Cloudflare.Worker<Misfiled>()("Misfiled", { objects: [Gateway] }) {}

// @ts-expect-error an entrypoint listed under `objects` is not an entrypoint of the Worker.
export const _misfiled = Gateway.from(Misfiled);

class Scoped extends Cloudflare.WorkerEntrypoint<Scoped, { tenant: () => Effect.Effect<string> }>()(
  "Scoped",
  { props: Schema.Struct({ tenant: Schema.String }) },
) {}

class ScopedHost extends Cloudflare.Worker<ScopedHost>()("ScopedHost", {
  entrypoints: [Scoped],
}) {}

export const _bound = Effect.gen(function* () {
  // Bound from another Worker, the binding is a function of the props too.
  const scoped = yield* Scoped.from(ScopedHost);
  const tenant: Effect.Effect<string> = scoped({ tenant: "acme" }).tenant();
  // @ts-expect-error there is no client to call without props.
  scoped.tenant();
  // @ts-expect-error props are checked against the declaration.
  scoped({ tenant: 1 });
  return tenant;
});

export const _inHost = Effect.gen(function* () {
  // In the host, the binding is a function of the props.
  const scoped = yield* Scoped;
  const tenant: Effect.Effect<string> = scoped({ tenant: "acme" }).tenant();
  // @ts-expect-error there is no client to call without props.
  scoped.tenant();
  // @ts-expect-error props are checked against the declaration.
  scoped({ tenant: 1 });
  // The entrypoint reads its props back typed.
  const props = yield* Scoped.props;
  return { tenant, read: Effect.map(props, ({ tenant }) => tenant.toUpperCase()) };
});
