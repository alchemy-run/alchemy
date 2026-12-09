import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";

/**
 * The tunnel whose connector (`cloudflared`, run by the test on this machine)
 * reaches the private network: a local origin, and the public Internet.
 */
export const BindingsTunnel = Cloudflare.Tunnel.Tunnel("VpcBindingsTunnel", {
  ingress: [{ service: "http_status:404" }],
});

/** A VPC service for `example.com:80`, resolved and reached by the connector. */
export const BindingsService = Effect.gen(function* () {
  const tunnel = yield* BindingsTunnel;
  return yield* Cloudflare.VpcService.VpcService("VpcBindingsService", {
    httpPort: 80,
    host: { hostname: "example.com", resolverNetwork: { tunnelId: tunnel.tunnelId } },
  });
});

const text = (response: { status: number; text: Effect.Effect<string, unknown> }) =>
  Effect.map(response.text, (body) => ({ status: response.status, body }));

/**
 * An Effect Worker with `Cloudflare.VpcService.Fetch` and
 * `Cloudflare.Tunnel.Network`. Routes, each answering `{ status, body }`, or
 * `{ error }` with 500:
 *
 * - `GET /service`: `GET http://example.com/` through the VPC service.
 * - `GET /network?url=`: `GET url` through the tunnel's network.
 * - `GET /tcp?address=host:port&path=`: an HTTP/1.0 request written over a raw
 *   TCP socket opened with `connect`, and the bytes that come back.
 */
export default class VpcBindingsWorker extends Cloudflare.Worker<VpcBindingsWorker>()(
  "VpcBindingsWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const service = yield* Cloudflare.VpcService.Fetch(yield* BindingsService);
    const network = yield* Cloudflare.Tunnel.Network(yield* BindingsTunnel);
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://worker");
        if (url.pathname === "/service") {
          const response = yield* service(HttpClientRequest.get("http://example.com/"));
          return yield* HttpServerResponse.json(yield* text(response));
        }
        if (url.pathname === "/network") {
          const response = yield* network.fetch(
            HttpClientRequest.get(url.searchParams.get("url") ?? ""),
          );
          return yield* HttpServerResponse.json(yield* text(response));
        }
        if (url.pathname === "/tcp") {
          const socket = yield* network.connect(url.searchParams.get("address") ?? "");
          // The socket connects when its reader opens, so open it before writing.
          const { pull } = yield* socket.reader;
          const writer = yield* socket.writer;
          yield* writer.write(
            `GET ${url.searchParams.get("path") ?? "/"} HTTP/1.0\r\nHost: origin\r\n\r\n`,
          );
          const chunks = yield* pull;
          const body = Array.from(chunks, (chunk) =>
            typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
          ).join("");
          return yield* HttpServerResponse.json({ status: 200, body });
        }
        return HttpServerResponse.text("not found", { status: 404 });
      }).pipe(
        Effect.scoped,
        Effect.catchCause((cause) =>
          HttpServerResponse.json({ error: String(cause) }, { status: 500 }),
        ),
      ),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(Cloudflare.VpcService.FetchBinding, Cloudflare.Tunnel.NetworkBinding),
    ),
  ),
) {}
