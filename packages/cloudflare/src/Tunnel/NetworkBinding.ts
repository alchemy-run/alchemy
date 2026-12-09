import type * as runtime from "@cloudflare/workers-types";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import { fromCloudflareSocket, type SocketAddress, type SocketOptions } from "../Fetcher.ts";
import { fetchWithFetcher } from "../Workers/FetcherRequest.ts";
import { isWorker, WorkerEnvironment } from "../Workers/Worker.ts";
import { Network, vpcNetworkBinding, type NetworkClient, type NetworkTarget } from "./Network.ts";

/**
 * Implementation of {@link Network} over the native `vpc_network` Worker
 * binding. Provide it on the Worker's Effect.
 *
 * @layer
 * @provides Cloudflare.Tunnel.Network
 * @product Workers VPC
 * @category Cloudflare One (Zero Trust)
 */
export const NetworkBinding = Layer.effect(
  Network,
  Effect.gen(function* () {
    const env = yield* WorkerEnvironment;

    return Effect.fn(function* (target: NetworkTarget) {
      const name = target === "default" ? "VPC_DEFAULT_NETWORK" : target.LogicalId;
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        // Deploy-time only: attach the network to the host Worker.
        const host = yield* Binding.Host;
        if (isWorker(host)) {
          yield* host.bind`${name}`({ bindings: [vpcNetworkBinding(name, target)] });
        }
      }
      // Lazy: `WorkerEnvironment` bindings are only populated at runtime.
      const fetcher = Effect.sync(
        () => (env as Record<string, runtime.Fetcher>)[name]!,
      ) as Effect.Effect<runtime.Fetcher, never, RuntimeContext>;

      return {
        fetch: (request: HttpClientRequest.HttpClientRequest) =>
          Effect.flatMap(fetcher, (f) => fetchWithFetcher(f, request, "VPC network fetch failed")),
        connect: (address: SocketAddress | string, options?: SocketOptions) =>
          Effect.map(fetcher, (f) => fromCloudflareSocket(f.connect(address, options))),
      } satisfies NetworkClient;
    });
  }),
);
