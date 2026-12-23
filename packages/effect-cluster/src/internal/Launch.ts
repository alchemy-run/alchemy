/**
 * Launch a runner: run every hosted class on Effect Cluster's HTTP runner,
 * with runner registration, shard locks and persisted messages in the
 * cluster's database, and serve the gateway callers reach the entities
 * through.
 *
 * What a runner is configured with arrives as {@link LaunchSettings}, so the
 * Alchemy bootstrap (which reads its environment) and `Runner.launch` (which
 * reads a Layer) share one launch.
 *
 * @internal
 */
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { NodeClusterHttp, NodeHttpServer } from "@effect/platform-node";
import {
  ClusterCron,
  ClusterSchema,
  ClusterWorkflowEngine,
  type RunnerAddress,
  ShardingConfig,
  Singleton,
} from "effect/cluster";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import type { SqlClient } from "effect/sql/SqlClient";
import type { Workflow as EffectWorkflow } from "effect/workflow";
import type { HostedCron } from "../Cron.ts";
import type { HostedEntity } from "../Entity.ts";
import { RunnerHost } from "../Host.ts";
import type { HostedSingleton } from "../Singleton.ts";
import type { HostedWorkflow } from "../Workflow.ts";
import { gatewayLayer } from "./Gateway.ts";
import type { ClusterStorage } from "./Storage.ts";

/** A class a runner hosts. */
export type Hosted = HostedEntity | HostedWorkflow | HostedSingleton | HostedCron;

/** What a runner is launched with. */
export interface LaunchSettings {
  /** The address other runners reach this one at. */
  readonly runnerAddress: RunnerAddress.RunnerAddress;
  /** The address this runner listens on. */
  readonly runnerListenAddress: RunnerAddress.RunnerAddress;
  /** The shard group the hosted classes live in. */
  readonly shardGroup: string;
  /** The shard groups this runner serves. Defaults to Effect Cluster's. */
  readonly assignedShardGroups?: ReadonlyArray<string> | undefined;
  /** Every shard group in the cluster, identical on every runner. */
  readonly availableShardGroups?: ReadonlyArray<string> | undefined;
  /** The client to the cluster's database. */
  readonly database: Layer.Layer<SqlClient, unknown>;
  /** Where the cluster keeps its messages and runner registrations, over `database`. */
  readonly storage: ClusterStorage;
  /** The bearer token callers present to the gateway. */
  readonly gatewayToken: string;
  /** The port the gateway listens on. */
  readonly gatewayPort: number;
}

/**
 * Host `hosted` on this runner, launch `launched` beside them, and run
 * until the scope closes.
 */
export const launchHosted = (
  hosted: ReadonlyArray<Hosted>,
  launched: ReadonlyArray<Layer.Layer<never, never, any>>,
  settings: LaunchSettings,
) =>
  Effect.gen(function* () {
    const group = settings.shardGroup;
    // Every hosted entity lives in this pool's own shard group.
    const placed = hosted
      .filter((entry): entry is HostedEntity => entry.kind === "entity")
      .map((entry) => ({
        ...entry,
        entity: entry.entity.annotate(ClusterSchema.ShardGroup, () => group),
      }));
    const workflows = hosted.filter((entry): entry is HostedWorkflow => entry.kind === "workflow");
    // Each workflow runs its handler with the services its Construction phase had.
    const workflowLayers = workflows.map((entry) =>
      (entry.workflow as EffectWorkflow.Workflow<string, any, any, any>).toLayer(
        (payload, executionId) =>
          Effect.provide(entry.execute(payload, executionId), entry.context) as Effect.Effect<
            any,
            any,
            never
          >,
      ),
    );
    const entityLayers = placed.map((entry) =>
      entry.entity
        .toLayer(
          // The instance phase runs with the services its Construction phase had.
          Effect.provide(entry.instance, entry.context) as Effect.Effect<any, never, any>,
          {
            maxIdleTime: entry.options.maxIdleTime,
            concurrency: entry.options.concurrency,
            mailboxCapacity: entry.options.mailboxCapacity,
            disableFatalDefects: entry.options.disableFatalDefects,
          },
        )
        // So does the entity itself: its RPCs' middleware is provided to its Layer.
        .pipe(Layer.provide(Layer.succeedContext(entry.context))),
    );
    const shardingConfig = {
      runnerAddress: Option.some(settings.runnerAddress),
      // Fly's private network is IPv6 only.
      runnerListenAddress: Option.some(settings.runnerListenAddress),
      ...(settings.assignedShardGroups !== undefined && settings.assignedShardGroups.length > 0
        ? { assignedShardGroups: [...settings.assignedShardGroups] }
        : {}),
      ...(settings.availableShardGroups !== undefined && settings.availableShardGroups.length > 0
        ? { availableShardGroups: [...settings.availableShardGroups] }
        : {}),
    };
    // The storage is the caller's: with the cluster's own sharding config.
    const storage = settings.storage.pipe(
      Layer.provide(ShardingConfig.layerFromEnv(shardingConfig)),
    );
    const cluster = NodeClusterHttp.layer({
      transport: "http",
      storage: "byo",
      shardingConfig,
      // Its client is what is launched beside the entities' too: an object
      // host keeps its instances' storage through it.
    }).pipe(Layer.provideMerge(storage), Layer.provideMerge(settings.database));
    // Singletons and crons run in this pool's shard group too, each with
    // the services its Construction phase had.
    const scheduled = hosted.flatMap((entry) =>
      entry.kind === "singleton"
        ? [
            Singleton.make(entry.name, Effect.provide(entry.run, entry.context), {
              shardGroup: group,
            }),
          ]
        : entry.kind === "cron"
          ? [
              ClusterCron.make({
                name: entry.name,
                cron: entry.cron,
                execute: Effect.provide(entry.run, entry.context),
                shardGroup: group,
                ...entry.options,
              }),
            ]
          : [],
    );
    const gateway = gatewayLayer(
      placed.map((entry) => entry.entity),
      settings.gatewayToken,
      new Map(workflows.map((entry) => [entry.workflow._tag, entry.workflow])),
    ).pipe(Layer.provide(NodeHttpServer.layer(createServer, { port: settings.gatewayPort })));

    yield* Effect.logInfo(
      `Effect Cluster runner ${settings.runnerAddress.host}:${settings.runnerAddress.port}: ${hosted
        .map((entry) =>
          entry.kind === "entity"
            ? entry.entity.type
            : entry.kind === "workflow"
              ? entry.workflow._tag
              : `${entry.kind} ${entry.name}`,
        )
        .join(", ")}`,
    );
    return yield* Layer.launch(
      Layer.mergeAll(
        ...(entityLayers as [Layer.Layer<never>]),
        ...(workflowLayers as Layer.Layer<never, never, any>[]),
        ...(scheduled as Layer.Layer<never, never, any>[]),
        // What the classes' Construction phases handed the runner.
        ...launched,
        gateway,
      ).pipe(
        // Workflows run on Effect Cluster's own engine, over the cluster.
        Layer.provide(ClusterWorkflowEngine.layer),
        Layer.provide(cluster),
      ),
    );
  });

/**
 * What a runner collects while the Layers that host classes on it build:
 * the {@link RunnerHost} they are given, and a way to read what they handed
 * it.
 */
export const collectHosted = Effect.gen(function* () {
  // Every class this runner hosts, and the Layers to launch beside them.
  const hostedRef = yield* Ref.make<ReadonlyArray<Hosted>>([]);
  const launchedRef = yield* Ref.make<ReadonlyArray<Layer.Layer<never, never, any>>>([]);
  const add = (built: Hosted) =>
    Ref.update(hostedRef, (all) =>
      built.kind === "entity" &&
      all.some((other) => other.kind === "entity" && other.entity.type === built.entity.type)
        ? all
        : [...all, built],
    );
  return {
    add,
    host: RunnerHost.of({
      host: (entity, layer) =>
        Effect.andThen(
          add(entity),
          Ref.update(launchedRef, (all) => [...all, layer]),
        ),
    }),
    hosted: Ref.get(hostedRef),
    launched: Ref.get(launchedRef),
  };
});

/**
 * The machine's own IPv4 addresses that other machines can reach: neither
 * loopback nor link-local (an agent's, a metadata endpoint's).
 */
export const externalAddresses: Effect.Effect<ReadonlyArray<string>> = Effect.sync(() =>
  Object.values(networkInterfaces())
    .flat()
    .filter((iface) => iface !== undefined && !iface.internal)
    .map((iface) => iface!.address)
    .filter((address) => !address.startsWith("169.254.") && !address.startsWith("fe80:"))
    .filter((address) => !address.includes(":")),
);
