import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { Echo, Gateway, Scoped } from "./gateway.ts";

/** Counts calls, so `Gateway.count` proves the Layer's binding is on the host. */
export class Tally extends Cloudflare.DurableObject<Tally>()(
  "Tally",
  Effect.gen(function* () {
    return Effect.gen(function* () {
      let count = 0;
      return { increment: () => Effect.sync(() => ++count) };
    });
  }),
) {}

/** A second entrypoint of the same Worker, declared with its implementation. */
export class Admin extends Cloudflare.WorkerEntrypoint<Admin>()(
  "Admin",
  Effect.succeed({
    whoami: () => Effect.succeed("Admin"),
  }),
) {}

/**
 * The Worker exporting `Gateway`, `Echo` and `Admin` beside its default
 * export. Its program yields only `Gateway`, to call it; the list is what
 * exports the other two.
 */
export class GatewayHost extends Cloudflare.Worker<GatewayHost>()("GatewayHost", {
  entrypoints: [Gateway, Echo, Scoped, Admin],
}) {}

/** The implementation of `Scoped`: answers with the tenant its call's props carry. */
export const ScopedLive = Scoped.make(
  Effect.gen(function* () {
    const props = yield* Scoped.props;
    return { tenant: () => props.pipe(Effect.map(({ tenant }) => tenant)) };
  }),
);

/** The implementation of `Echo`. */
export const EchoLive = Echo.make(
  Effect.succeed({ echo: (text: string) => Effect.succeed(`echo:${text}`) }),
);

/** The implementation of `Gateway`, provided to the Worker that exports it. */
export const GatewayLive = Gateway.make(
  Effect.gen(function* () {
    const exec = yield* Cloudflare.WorkerExecutionContext;
    const tallies = yield* Tally;
    return {
      greet: (name: string) => Effect.succeed(`hello ${name} from Gateway`),
      getProps: () => exec.props,
      count: () => tallies.getByName("default").increment(),
    };
  }),
);

/**
 * GET /             →  the default export
 * GET /self-greet   →  the Worker's own `Gateway`, through the client
 *                      `yield* Gateway` returns
 * GET /self-scoped?tenant=foo  →  the Worker's own `Scoped`, called with
 *                      props through the binding `yield* Scoped` returns
 */
export default GatewayHost.make(
  { main: import.meta.url },
  Effect.gen(function* () {
    const gateway = yield* Gateway;
    const scoped = yield* Scoped;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://x");
        if (url.pathname === "/self-scoped") {
          const tenant = url.searchParams.get("tenant") ?? "none";
          return HttpServerResponse.text(`via-self:${yield* scoped({ tenant }).tenant()}`);
        }
        if (url.pathname === "/self-greet") {
          return HttpServerResponse.text(`via-self:${yield* gateway.greet("self")}`);
        }
        return HttpServerResponse.text("default");
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.succeed(HttpServerResponse.text(`host failed: ${String(cause)}`, { status: 500 })),
        ),
      ),
    };
  }).pipe(Effect.provide(Layer.mergeAll(GatewayLive, EchoLive, ScopedLive))),
);
