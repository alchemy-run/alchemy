import * as Fly from "@alchemy.run/fly";
import * as Output from "alchemy/Output";
import type { Stack } from "alchemy/Stack";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import type { ClusterBucket, PoolHost } from "../Host.ts";
import { makePoolLayer, type PoolSettings } from "../internal/PoolHost.ts";
import type { Providers } from "../Providers.ts";

export interface MachinePoolOptions extends PoolSettings {
  /**
   * Number of nodes. Each is one Fly Machine running one workerd instance:
   * it runs JavaScript on one thread, so more Machines use more cores.
   * @default 2
   */
  replicas?: number;
  /**
   * Fly region of the pool.
   * @default "iad"
   */
  region?: Fly.Region;
  /**
   * Machine size of each node.
   * @default { cpus: 1, memoryMb: 1024 }
   */
  guest?: Fly.MachineGuest;
  /**
   * The Fly private network the nodes reach each other on. Only Apps on
   * the same network can reach the port the nodes use between themselves.
   * @default a network for the stack and stage
   */
  network?: string;
}

/**
 * Run a workerd pool on Fly: one App whose Machines are the pool's nodes,
 * each serving every Worker given the pool. The nodes form a cluster
 * through the pool's bucket and reach each other on the App's private
 * network, which is IPv6. Fly's proxy publishes each Worker's port on the
 * App's hostname, with TLS: a Worker's `url` is `https://<app>.fly.dev:<port>`.
 *
 * The Machines never stop when idle: a node that stops leaves the cluster,
 * and its Durable Objects move to the others.
 *
 * The pool is given its bucket as a Layer. Fly has no bucket a node can
 * reach as its own identity, so the nodes sign in with a key:
 * `WorkerdCloudflare.R2Bucket` declares a bucket and a token for it, and
 * `Workerd.ExternalBucket` names one you already have.
 *
 * ### Running Workers on Fly
 * **Example:** Three Machines, with the cluster's state in R2
 * ```typescript
 * export const Bucket = WorkerdCloudflare.R2Bucket("State");
 *
 * export const Default = WorkerdFly.MachinePool("Default", { replicas: 3 }).pipe(
 *   Layer.provide(Bucket),
 * );
 * ```
 *
 * **Example:** Larger Machines in another region
 * ```typescript
 * export const Default = WorkerdFly.MachinePool("Default", {
 *   region: "fra",
 *   guest: { cpus: 2, memoryMb: 2048 },
 * }).pipe(Layer.provide(Bucket));
 * ```
 *
 * @layer
 * @provides Workerd.PoolHost
 * @product Fly
 */
export const MachinePool = (
  id: string,
  options: MachinePoolOptions = {},
): Layer.Layer<PoolHost, never, Stack | Providers | ClusterBucket | Fly.Providers> =>
  makePoolLayer<Providers | Fly.Providers | Stack, { readonly name: string }>({
    label: "WorkerdFly.MachinePool",
    id,
    settings: options,
    // Fly App names are at most 30 characters.
    nameLength: 30,
    // The App is named after the pool, so its hostname is known up front.
    ingress: (name) => Effect.succeed({ name }),
    url: (ingress, socket) =>
      Effect.succeed({ url: `https://${ingress.name}.fly.dev:${socket.port}` }),
    nodes: ({ name, program, environment, secrets, sockets, stopGracePeriod }) =>
      Effect.gen(function* () {
        const service = yield* Fly.Service(`${id}Pool`, {
          name,
          network: options.network ?? (yield* Fly.stackNetwork),
          context: program.pipe(Output.map((p) => p.dir)) as unknown as string,
          region: options.region ?? "iad",
          count: options.replicas ?? 2,
          guest: options.guest ?? { cpus: 1, memoryMb: 1024 },
          // workerd hands its objects to the other nodes before it exits.
          shutdown: { signal: "SIGTERM", timeout: `${stopGracePeriod} seconds` },
          // Each Worker's port, with TLS, on the App's hostname. A node is
          // never stopped for being idle: it would leave the cluster.
          services: sockets.pipe(
            Output.map((all) =>
              all.map((socket) => ({
                protocol: "tcp",
                internalPort: socket.port,
                ports: [{ port: socket.port, handlers: ["tls", "http"] }],
                autostart: true,
                autostop: "off" as const,
              })),
            ),
          ) as unknown as Fly.MachineService[],
          env: Output.all(environment, secrets).pipe(
            Output.map(([env, secret]) => ({
              ...env,
              ...secret,
              // Each Machine finds its own address among the App's.
              WORKERD_CLUSTER_DISCOVER: `${name}.internal`,
            })),
          ) as unknown as Record<string, string>,
        });
        return service.appName;
      }),
  });
