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

// Declared props are passed to `from`, and the client is the entrypoint's shape.
export const _scoped: Effect.Effect<{ tenant: () => Effect.Effect<string> }, never, unknown> =
  Scoped.from(ScopedHost, { props: { tenant: "acme" } });

// @ts-expect-error an entrypoint that declares props cannot be bound without them.
export const _noProps = Scoped.from(ScopedHost);

// @ts-expect-error props are checked against the declaration.
export const _wrongProps = Scoped.from(ScopedHost, { props: { tenant: 1 } });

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
