import * as Docker from "@alchemy.run/docker";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import type { Stack } from "alchemy/Stack";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import type { ClusterBucket, PoolHost } from "../Host.ts";
import { makePoolLayer, type PoolSettings } from "../internal/PoolHost.ts";
import type { Providers } from "../Providers.ts";
import type { VersityBucketShape } from "./VersityBucket.ts";

export interface SwarmPoolOptions extends PoolSettings {
  /**
   * Number of nodes. Each is one workerd instance: it runs JavaScript on
   * one thread, so more nodes use more cores.
   * @default 1
   */
  replicas?: number;
  /**
   * The hostname callers reach the swarm's published ports at: the name a
   * Worker's `url` is built from.
   * @default "localhost"
   */
  hostname?: string;
  /**
   * The overlay network the nodes reach each other on, when the pool was
   * given a bucket that is on no Docker network (R2, S3): a
   * `Docker.Network`, or `{ name }` of one. Ignored with a
   * `WorkerdDocker.VersityBucket`, whose network the nodes join.
   * @default an overlay network of the pool's own
   */
  network?:
    | { name: Input<string> }
    | Effect.Effect<{ name: Input<string> }, never, Docker.Providers>;
  /**
   * The Docker engine to build the node image and run the nodes on: a
   * context name, a `Docker.Context`, or a `Docker.Swarm`.
   * @default the current Docker context
   */
  context?: Docker.Docker.EngineRef;
}

const isOnDocker = (bucket: unknown): bucket is VersityBucketShape =>
  typeof bucket === "object" && bucket !== null && "network" in bucket;

/**
 * Run a workerd pool on a Docker swarm: a swarm service whose tasks are
 * the pool's nodes, each serving every Worker given the pool. The nodes
 * form a cluster through the pool's bucket and reach each other on an
 * overlay network. Each Worker's port is published on the swarm, so a
 * request to any swarm node reaches one of the pool's nodes.
 *
 * The pool is given its bucket as a Layer. `WorkerdDocker.VersityBucket`
 * runs a store on the swarm, which suits one machine. On a swarm of
 * several, provide an R2 or S3 bucket with `Workerd.ExternalBucket`.
 *
 * ### Running Workers on Docker
 * **Example:** Three nodes on the local swarm
 * ```typescript
 * export const Bucket = WorkerdDocker.VersityBucket("State");
 *
 * export const Default = WorkerdDocker.SwarmPool("Default", { replicas: 3 }).pipe(
 *   Layer.provide(Bucket),
 * );
 * ```
 *
 * **Example:** A Worker on the pool
 * ```typescript
 * export default class Api extends Workerd.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     return { fetch: Effect.succeed(HttpServerResponse.text("ok")) };
 *   }).pipe(Effect.provide(Default)),
 * ) {}
 * ```
 *
 * ### Running on a remote engine
 * **Example:** A swarm reached over SSH, named in each Worker's URL
 * ```typescript
 * export const Default = WorkerdDocker.SwarmPool("Default", {
 *   // A Docker context on this machine, e.g. `docker context create vps --docker host=ssh://deploy@vps`.
 *   context: "vps",
 *   hostname: "vps.example.com",
 *   replicas: 2,
 * }).pipe(Layer.provide(Bucket));
 * ```
 *
 * @layer
 * @provides Workerd.PoolHost
 * @product Docker
 */
export const SwarmPool = (
  id: string,
  options: SwarmPoolOptions = {},
): Layer.Layer<PoolHost, never, Stack | Providers | ClusterBucket | Docker.Providers> => {
  const context = options.context === undefined ? {} : { context: options.context };
  const imageContext = Docker.dockerEngineContextName(options.context);
  return makePoolLayer<Providers | Docker.Providers, { readonly network: string }>({
    label: "WorkerdDocker.SwarmPool",
    id,
    settings: options,
    ingress: () =>
      // The network the nodes reach each other on: the bucket's when it
      // is on one, which `nodes` joins beside this one.
      (options.network === undefined
        ? Docker.Network(`${id}Network`, { driver: "overlay", ...context })
        : Effect.isEffect(options.network)
          ? options.network
          : Effect.succeed(options.network)
      ).pipe(Effect.map((network) => ({ network: network.name as string }))),
    url: (_, socket) =>
      Effect.succeed({ url: `http://${options.hostname ?? "localhost"}:${socket.port}` }),
    nodes: ({ ingress, name, program, environment, secrets, sockets, stopGracePeriod, bucket }) =>
      Effect.gen(function* () {
        // Tagged with the program's hash, so a changed program is a new image.
        const image = yield* Docker.Image(`${id}NodeImage`, {
          build: { context: program.pipe(Output.map((p) => p.dir)) as unknown as string },
          tag: program.pipe(Output.map((p) => p.hash)) as unknown as string,
          skipPush: true,
          ...(imageContext === undefined ? {} : { context: imageContext }),
        });
        const service = yield* Docker.Service(`${id}Pool`, {
          name,
          image: image.imageRef,
          replicas: options.replicas ?? 1,
          ...context,
          networks: [
            { name: ingress.network },
            ...(isOnDocker(bucket) ? [{ name: bucket.network.name as string }] : []),
          ],
          // Every Worker's socket, published on the same port of the swarm.
          ports: sockets.pipe(
            Output.map((all) =>
              all.map((socket) => ({ external: socket.port, internal: socket.port })),
            ),
          ) as unknown as Docker.Service.PortMapping[],
          // workerd hands its objects to the other nodes before it exits.
          stopGracePeriod: `${stopGracePeriod}s`,
          environment: Output.all(environment, secrets).pipe(
            Output.map(([env, secret]) => ({
              ...env,
              ...Object.fromEntries(
                Object.entries(secret).map(([key, value]) => [key, Redacted.value(value)]),
              ),
              // Each node finds its own address among the service's tasks.
              WORKERD_CLUSTER_DISCOVER: `tasks.${name}`,
            })),
          ) as unknown as Record<string, string>,
        });
        return service.id;
      }),
  });
};
