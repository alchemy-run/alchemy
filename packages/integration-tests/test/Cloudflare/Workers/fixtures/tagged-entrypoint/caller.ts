import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { Echo, Gateway, Scoped } from "./gateway.ts";
import { Admin, GatewayHost } from "./host.ts";

/**
 * Effect Worker binding two entrypoints of another Effect Worker with
 * `Entrypoint.from(worker)`.
 *
 * GET /greet?name=foo  →  `Gateway.greet(name)`
 * GET /props           →  JSON of `Gateway`'s `ctx.props`
 * GET /count           →  `Gateway.count()`, which calls a Durable Object
 * GET /whoami          →  `Admin.whoami()`
 * GET /echo?text=foo   →  `Echo.echo(text)`
 * GET /scoped          →  `Scoped.tenant()`, the tenant this binding's props carry
 */
export default class GatewayCaller extends Cloudflare.Worker<GatewayCaller>()(
  "GatewayCaller",
  { main: import.meta.url },
  Effect.gen(function* () {
    const gateway = yield* Gateway.from(GatewayHost, { props: { tenant: "caller" } });
    const admin = yield* Admin.from(GatewayHost);
    const echo = yield* Echo.from(GatewayHost);
    const scoped = yield* Scoped.from(GatewayHost, { props: { tenant: "caller" } });

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://x");
        if (url.pathname === "/greet") {
          return HttpServerResponse.text(
            yield* gateway.greet(url.searchParams.get("name") ?? "world"),
          );
        }
        if (url.pathname === "/props") {
          return yield* HttpServerResponse.json(yield* gateway.getProps());
        }
        if (url.pathname === "/count") {
          return HttpServerResponse.text(String(yield* gateway.count()));
        }
        if (url.pathname === "/whoami") {
          return HttpServerResponse.text(yield* admin.whoami());
        }
        if (url.pathname === "/scoped") {
          return HttpServerResponse.text(yield* scoped.tenant());
        }
        if (url.pathname === "/echo") {
          return HttpServerResponse.text(yield* echo.echo(url.searchParams.get("text") ?? ""));
        }
        return HttpServerResponse.text("caller up");
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.succeed(
            HttpServerResponse.text(`caller failed: ${String(cause)}`, { status: 500 }),
          ),
        ),
      ),
    };
  }),
) {}
