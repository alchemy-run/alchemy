import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import type { VpcService } from "./VpcService.ts";

/**
 * Send requests from an Effect Worker to a private host behind a
 * {@link VpcService}.
 *
 * `yield* Cloudflare.VpcService.Fetch(service)` binds the service to the
 * Worker as a `vpc_service` binding and returns a function from
 * `HttpClientRequest` to `HttpClientResponse`. Every request goes to the
 * service's host and port through its Cloudflare Tunnel, whatever host the
 * URL names; the URL's path and query are kept. Async Workers get the same
 * binding by passing the service in `env`, where it is typed as a `Fetcher`.
 *
 * ### Calling a private service
 * **Example:** Fetch a private API from an Effect Worker
 * ```typescript
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpClientRequest from "effect/http/HttpClientRequest";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Internal = Effect.gen(function* () {
 *   const tunnel = yield* Cloudflare.Tunnel.Tunnel("Tunnel");
 *   return yield* Cloudflare.VpcService.VpcService("Internal", {
 *     host: { ipv4: "10.0.0.12", network: { tunnelId: tunnel.tunnelId } },
 *   });
 * });
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const internal = yield* Cloudflare.VpcService.Fetch(yield* Internal);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const response = yield* internal(HttpClientRequest.get("http://internal/orders"));
 *         return HttpServerResponse.text(yield* response.text);
 *       }),
 *     };
 *   }).pipe(Effect.provide(Cloudflare.VpcService.FetchBinding)),
 * ) {}
 * ```
 *
 * @see https://developers.cloudflare.com/workers-vpc/configuration/vpc-services/
 *
 * @binding
 * @product Workers VPC
 * @category Networking
 */
export interface Fetch extends Binding.Service<
  Fetch,
  "Cloudflare.VpcService.Fetch",
  (
    service: VpcService,
  ) => Effect.Effect<
    (
      request: HttpClientRequest.HttpClientRequest,
    ) => Effect.Effect<
      HttpClientResponse.HttpClientResponse,
      HttpClientError.RequestError,
      RuntimeContext
    >
  >
> {}

export const Fetch = Binding.Service<Fetch>("Cloudflare.VpcService.Fetch");
