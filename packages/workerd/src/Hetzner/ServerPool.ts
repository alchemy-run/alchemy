import * as Hetzner from "@alchemy.run/hetzner";
import * as Output from "alchemy/Output";
import type { Stack } from "alchemy/Stack";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import type { ClusterBucket, PoolHost } from "../Host.ts";
import { CLUSTER_PORT } from "../internal/Naming.ts";
import { makePoolLayer, type PoolSettings } from "../internal/PoolHost.ts";
import type { Providers } from "../Providers.ts";

export interface ServerPoolOptions extends PoolSettings {
  /**
   * Number of nodes. Each is one Server running one workerd instance: it
   * runs JavaScript on one thread, so more Servers use more cores.
   * @default 2
   */
  replicas?: number;
  /**
   * Server type of each node. `cax` types are arm64.
   * @default "cx23"
   */
  serverType?: string;
  /**
   * Location of the Servers and their Network.
   * @default "nbg1"
   */
  location?: string;
  /**
   * The private range of the Network the nodes reach each other on.
   * @default "10.71.0.0/16"
   */
  ipRange?: string;
}

/** The network zone a location is in, which a Network's subnet names. */
const networkZoneOf = (location: string) =>
  location.startsWith("ash")
    ? "us-east"
    : location.startsWith("hil")
      ? "us-west"
      : location.startsWith("sin")
        ? "ap-southeast"
        : "eu-central";

interface Ingress {
  readonly network: Hetzner.Network;
  readonly servers: ReadonlyArray<Hetzner.Server>;
}

/**
 * Run a workerd pool on Hetzner Cloud: Servers that are the pool's nodes,
 * each running workerd in Docker and serving every Worker given the pool.
 * The nodes form a cluster through the pool's bucket and reach each other
 * on a private Network, which their firewall does not open to the internet.
 *
 * Each Worker's port is open on every Server's public address, in plain
 * HTTP. A Worker's `url` names the first Server: put a Load Balancer or a
 * DNS name in front of the Servers to spread requests and terminate TLS.
 *
 * The pool is given its bucket as a Layer. The nodes sign in with a key:
 * `WorkerdCloudflare.R2Bucket` declares a bucket and a token for it, and
 * `Workerd.ExternalBucket` names one you already have, such as a Hetzner
 * Object Storage bucket.
 *
 * ### Running Workers on Hetzner
 * **Example:** Three Servers, with the cluster's state in R2
 * ```typescript
 * export const Bucket = WorkerdCloudflare.R2Bucket("State");
 *
 * export const Default = WorkerdHetzner.ServerPool("Default", { replicas: 3 }).pipe(
 *   Layer.provide(Bucket),
 * );
 * ```
 *
 * **Example:** arm64 Servers in the US
 * ```typescript
 * export const Default = WorkerdHetzner.ServerPool("Default", {
 *   serverType: "cax11",
 *   location: "hil",
 * }).pipe(Layer.provide(Bucket));
 * ```
 *
 * @layer
 * @provides Workerd.PoolHost
 * @product Hetzner
 */
export const ServerPool = (
  id: string,
  options: ServerPoolOptions = {},
): Layer.Layer<PoolHost, never, Stack | Providers | ClusterBucket | Hetzner.Providers> =>
  makePoolLayer<Providers | Hetzner.Providers, Ingress>({
    label: "WorkerdHetzner.ServerPool",
    id,
    settings: options,
    // The Servers are declared before their services: a Worker's address
    // is the first Server's, which the Worker's own configuration names.
    ingress: () =>
      Effect.gen(function* () {
        const location = options.location ?? "nbg1";
        const network = yield* Hetzner.Network(`${id}Network`, {
          ipRange: options.ipRange ?? "10.71.0.0/16",
          subnets: [{ type: "cloud", networkZone: networkZoneOf(location) }],
        });
        // Every port but the one the nodes reach each other on, which only
        // the private Network carries: a firewall filters the public address.
        const firewall = yield* Hetzner.Firewall(`${id}Firewall`, {
          rules: [`1-${CLUSTER_PORT - 1}`, `${CLUSTER_PORT + 1}-65535`].map((port) => ({
            description: "SSH, which deploys the nodes, and the Workers' ports",
            direction: "in" as const,
            protocol: "tcp" as const,
            port,
            sourceIps: ["0.0.0.0/0", "::/0"],
          })),
        });
        const servers: Hetzner.Server[] = [];
        for (let i = 0; i < (options.replicas ?? 2); i++) {
          servers.push(
            yield* Hetzner.Server(`${id}Node${i}`, {
              serverType: options.serverType ?? "cx23",
              image: "ubuntu-24.04",
              location,
              // IPv4 deploys over SSH and serves the Workers; IPv6 would only spend an address.
              enableIpv6: false,
              networks: [network],
              firewalls: [firewall],
            }),
          );
        }
        return { network, servers };
      }),
    url: (ingress, socket) =>
      Effect.succeed({
        url: Output.interpolate`http://${ingress.servers[0]!.ipv4}:${socket.port}`,
      }),
    nodes: ({ ingress, program, environment, secrets }) =>
      Effect.gen(function* () {
        const env = Output.all(environment, secrets).pipe(
          Output.map(([plain, secret]) => ({
            ...plain,
            ...secret,
            // A Server has Docker's bridge beside the Network: the node's
            // address is the one in the Network's range.
            WORKERD_CLUSTER_NETWORK: options.ipRange ?? "10.71.0.0/16",
          })),
        ) as unknown as Record<string, string>;
        const services: Hetzner.Service[] = [];
        for (const [i, server] of ingress.servers.entries()) {
          services.push(
            yield* Hetzner.Service(`${id}Node${i}Service`, {
              server,
              // The node image, built for the Server's architecture and run
              // on its host network: workerd finds its private address there.
              context: program.pipe(Output.map((p) => p.dir)) as unknown as string,
              env,
            }),
          );
        }
        return Output.all(...services.map((service) => service.unitName));
      }),
  });
