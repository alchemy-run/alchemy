import * as Workerd from "@alchemy.run/workerd";
import * as Output from "alchemy/Output";
import { Random } from "alchemy/Random";
import { Self } from "alchemy/Self";
import type { Stack } from "alchemy/Stack";
import type * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import type { Entity } from "../Entity.ts";
import { registerRouteBinder, routeType } from "../internal/Gateway.ts";
import type { HostedClass } from "../internal/HostedRuntime.ts";
import { HOSTED_TYPES, stackDnsLabel } from "../internal/Naming.ts";
import { writePoolEntry } from "../internal/ObjectPoolEntry.ts";
import { PoolHost } from "../internal/PoolHostService.ts";
import { Pool as PoolResource, type PoolEntity } from "../Pool.ts";
import type { Providers } from "../Providers.ts";
import { ENTITY_OBJECT_CLASS } from "./internal/Objects.ts";
import { poolWorker } from "./PoolWorker.ts";

// A Worker on the same workerd pool that calls a class this pool hosts
// gets a service binding to the pool's Worker, and for an entity the
// namespace of its instances' objects, to open WebSockets to them directly.
// A Worker on another pool has neither in its nodes' config: it calls the
// gateway's URL.
registerRouteBinder((key, { host, worker, pool }, objects) =>
  Effect.gen(function* () {
    if (globalThis.__ALCHEMY_RUNTIME__ || host !== "workerd") return;
    const caller = Option.getOrUndefined(
      yield* Effect.serviceOption(
        (Workerd.Worker as unknown as { Self: Context.Key<Workerd.Worker, Workerd.Worker> }).Self,
      ),
    );
    if (caller === undefined) return;
    const nodes = Option.getOrUndefined(yield* Effect.serviceOption(Workerd.PoolHost));
    if (nodes === undefined || nodes.id !== pool) return;
    yield* caller.bind`${key}`({
      bindings: [
        { type: "service", name: key, service: worker as string },
        ...(objects === undefined
          ? []
          : [
              {
                type: "durable_object_namespace" as const,
                name: objects,
                className: ENTITY_OBJECT_CLASS,
                scriptName: worker as string,
              },
            ]),
      ],
    });
  }),
);

export interface DurableObjectPoolOptions {
  /**
   * The name the cluster is known by, used for its Worker's entry.
   * @default ${stack}-${stage}-${id}
   */
  name?: string;
}

/** An external program needs runners that run Node, which workerd doesn't. */
export class ExternalProgramOnWorkerd extends Data.TaggedError("Cluster.ExternalProgramOnWorkerd")<{
  readonly message: string;
}> {}

/**
 * Run an Effect Cluster on a workerd pool: one Worker, on the pool's
 * nodes, that hosts every class given this pool on Durable Objects. Each
 * entity instance is a Durable Object named by its type and id, so there
 * are no shards, no runners to place it on, and no database: the object's
 * own SQLite holds its persisted messages, which workerd replicates to the
 * pool's bucket. Each workflow execution is a Durable Object too, and each
 * singleton and cron one that its alarm keeps awake.
 *
 * It is given the workerd pool whose nodes run it as a Layer. Callers
 * anywhere reach the entities through the Worker's gateway; a Worker on
 * the same workerd pool calls it through a service binding.
 *
 * ### Running entities on workerd
 * **Example:** Runners on Durable Objects, on a Docker Swarm pool
 * ```typescript
 * export const Nodes = WorkerdDocker.SwarmPool("Nodes", { replicas: 3 }).pipe(
 *   Layer.provide(WorkerdDocker.VersityBucket("State")),
 * );
 *
 * export const Default = ClusterWorkerd.DurableObjectPool("Default").pipe(Layer.provide(Nodes));
 * ```
 *
 * @primitive
 */
export const DurableObjectPool = (
  id: string,
  options: DurableObjectPoolOptions = {},
): Layer.Layer<PoolHost, never, Stack | Providers | Workerd.Providers | Workerd.PoolHost> =>
  Layer.effect(
    PoolHost,
    Effect.gen(function* () {
      // What was provided to the pool, like an entity's RPC middleware,
      // goes with every class they host.
      const services = yield* Effect.context<never>();
      const self = Option.getOrUndefined(yield* Effect.serviceOption(Self));
      const hostsSelf = self !== undefined && HOSTED_TYPES.has(self.Type);
      if (globalThis.__ALCHEMY_RUNTIME__) {
        if (hostsSelf) yield* (self as unknown as HostedClass).provideServices(services);
        return {
          host: (hosted) => hosted.provideServices(services),
          deployExternal: () => Effect.void,
        } satisfies PoolHost["Service"];
      }
      const name = options.name ?? (yield* stackDnsLabel(id));
      const workerId = `${id}Pool`;
      const nodes = yield* Workerd.PoolHost;
      const context = yield* Effect.context<
        Stack | Providers | Workerd.Providers | Workerd.PoolHost
      >();

      /** Put `hosted` on the pool, and bind the gateway onto `resource`. */
      const deploy = Effect.fn(function* (
        hosted: PoolEntity,
        env: Record<string, unknown>,
        resource: Entity,
      ) {
        const pool = yield* PoolResource(id, { name });
        const token = yield* Random(`${id}GatewayToken`, {
          bytes: 32,
        }) as unknown as Effect.Effect<Random, never, Providers>;
        yield* pool.bind`${hosted.name}`({ entities: [hosted], env });
        // Where the gateway is, known before its Worker exists: the classes
        // it hosts call each other, so they can't wait for it.
        const gateway = yield* nodes.locate(workerId);
        const worker = yield* poolWorker(
          workerId,
          {
            main: (yield* writePoolEntry(
              "@alchemy.run/effect-cluster/Workerd/PoolWorker",
              id,
              workerId,
              pool,
            )) as unknown as string,
            env: {
              // The classes' own environment, which only the deploy knows
              // the keys of: one secret, unpacked when the Worker starts.
              CLUSTER_ENV: pool.env.pipe(
                Output.map((values) => Redacted.make(JSON.stringify(values))),
              ),
              CLUSTER_POOL: name,
              CLUSTER_GATEWAY_TOKEN: token.text,
            } as unknown as Record<string, string>,
          },
          [],
        );
        // The Worker's own Effect was given no pool Layer: these nodes host it.
        yield* nodes.host(worker as unknown as Workerd.Worker);
        // Callers that are Workers on these nodes reach the gateway through
        // a service binding.
        routeType(hosted.name, { host: "workerd", worker: gateway.name, pool: nodes.id });
        // What callers need to reach the entity through the gateway.
        yield* resource.bind`Pool`({
          pool: name,
          gateway: gateway.url as string,
          token: token.text,
        });
      }, Effect.provide(context));

      const host = (hosted: HostedClass) =>
        Effect.andThen(
          hosted.provideServices(services),
          hosted.registerPool((env) =>
            deploy(
              {
                name: hosted.LogicalId,
                module: hosted.Props.main,
                handler: hosted.Props.handler ?? "default",
              },
              env,
              hosted as unknown as Entity,
            ),
          ),
        );

      if (hostsSelf) yield* host(self as unknown as HostedClass);

      return {
        host,
        deployExternal: ({ type }) =>
          Effect.die(
            new ExternalProgramOnWorkerd({
              message:
                `Cluster.Entity '${type}' runs an existing Effect Cluster program, which needs Node: ` +
                `give it a pool on another host, like ClusterDocker.SwarmPool or ClusterAWS.EcsPool.`,
            }),
          ),
      } satisfies PoolHost["Service"];
    }),
  );
