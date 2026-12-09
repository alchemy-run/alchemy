import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import { isResourceOfType } from "alchemy/Resource";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import type { SocketAddress, SocketOptions, TcpSocket } from "../Fetcher.ts";
import type { Tunnel } from "./Tunnel.ts";
import type { VirtualNetwork } from "./VirtualNetwork.ts";

/**
 * The private network a {@link Network} binding reaches: everything behind
 * one {@link Tunnel}, one {@link VirtualNetwork}, or `"default"`, the
 * account's default network (Mesh nodes, routes, WAN on-ramps and Gateway
 * egress).
 */
export type NetworkTarget = Tunnel | VirtualNetwork | "default";

/** A client for a private network, from {@link Network}. */
export interface NetworkClient {
  /** Send an HTTP request to any address the network can reach. */
  fetch(
    request: HttpClientRequest.HttpClientRequest,
  ): Effect.Effect<
    HttpClientResponse.HttpClientResponse,
    HttpClientError.RequestError,
    RuntimeContext
  >;
  /** Open a plaintext TCP connection to `host:port` on the network. */
  connect(
    address: SocketAddress | string,
    options?: SocketOptions,
  ): Effect.Effect<TcpSocket, never, RuntimeContext>;
}

/**
 * Reach a whole private network from an Effect Worker, without registering
 * each host and port as a `VpcService`.
 *
 * `yield* Cloudflare.Tunnel.Network(tunnel)` binds the network to the Worker
 * as a `vpc_network` binding. The address in each request decides where it
 * goes: `fetch` sends HTTP, `connect` opens a plaintext TCP socket (for
 * Redis, MQTT or a custom protocol). Deploying it needs a credential with the
 * `Connectivity Directory Admin` role. Async Workers get the same binding by
 * passing the tunnel or virtual network in `env`.
 *
 * ### Reaching a private network
 * **Example:** Fetch and connect through a tunnel
 * ```typescript
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpClientRequest from "effect/http/HttpClientRequest";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Office = Cloudflare.Tunnel.Tunnel("Office");
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const office = yield* Cloudflare.Tunnel.Network(yield* Office);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const response = yield* office.fetch(HttpClientRequest.get("http://10.0.1.50/data"));
 *         const redis = yield* office.connect("10.0.1.60:6379");
 *         return HttpServerResponse.text(yield* response.text);
 *       }).pipe(Effect.scoped, Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Cloudflare.Tunnel.NetworkBinding)),
 * ) {}
 * ```
 *
 * **Example:** The account's default network
 * ```typescript
 * const network = yield* Cloudflare.Tunnel.Network("default");
 * ```
 *
 * @see https://developers.cloudflare.com/workers-vpc/configuration/vpc-networks/
 *
 * @binding
 * @product Workers VPC
 * @category Cloudflare One (Zero Trust)
 */
export interface Network extends Binding.Service<
  Network,
  "Cloudflare.Tunnel.Network",
  (target: NetworkTarget) => Effect.Effect<NetworkClient>
> {}

export const Network = Binding.Service<Network>("Cloudflare.Tunnel.Network");

/** The account's default network, as a `vpc_network` binding's `networkId`. */
const DEFAULT_NETWORK_ID = "cf1:network";

const isVirtualNetwork = (target: NetworkTarget): target is VirtualNetwork =>
  isResourceOfType(target, "Cloudflare.Tunnel.VirtualNetwork");

/** Whether an `env` value is a tunnel or virtual network, bound as a `vpc_network`. */
export const isNetworkTarget = (value: unknown): value is Tunnel | VirtualNetwork =>
  isResourceOfType(value, "Cloudflare.Tunnel.Tunnel") ||
  isResourceOfType(value, "Cloudflare.Tunnel.VirtualNetwork");

/** The binding name and `vpc_network` target fields for `target`. */
export const vpcNetworkBinding = (name: string, target: NetworkTarget) =>
  target === "default"
    ? { type: "vpc_network" as const, name, networkId: DEFAULT_NETWORK_ID }
    : isVirtualNetwork(target)
      ? {
          type: "vpc_network" as const,
          name,
          networkId: target.virtualNetworkId.pipe(Output.map((id) => `cf1:vnet:${id}`)),
        }
      : { type: "vpc_network" as const, name, tunnelId: (target as Tunnel).tunnelId };
