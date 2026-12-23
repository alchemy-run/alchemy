/**
 * The settings of a runner you launch yourself (`Runner.launch`), as a
 * Layer. It holds no Node-only import, so a Layer that is also built in a
 * Worker can name it.
 *
 * @module
 */
import type * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";

/** What a runner is configured with. */
export interface RunnerSettings {
  /**
   * The Postgres URL of the cluster's database: runners register in it,
   * lock their shards in it, and keep persisted messages and every
   * object's rows in it.
   */
  readonly databaseUrl: Redacted.Redacted<string>;
  /**
   * At most how many connections the runner holds to the database, for the
   * cluster's own work and the storage of the objects it hosts. During a
   * rollout old and new runners both hold them: keep
   * `2 × replicas × databaseConnections` under the database's
   * `max_connections`.
   * @default the Postgres client's default (10)
   */
  readonly databaseConnections?: number;
  /**
   * The token callers present to the gateway (`Gateway.layer`'s
   * `token`). Every runner of a cluster takes the same one.
   */
  readonly gatewayToken: Redacted.Redacted<string>;
  /**
   * The port the gateway listens on.
   * @default 34500
   */
  readonly gatewayPort?: number;
  /**
   * The shard group the runner's entities live in. Every runner that serves
   * the same entities takes the same one.
   * @default "default"
   */
  readonly shardGroup?: string;
  /**
   * Every shard group in the cluster. Effect Cluster numbers each shard's
   * lock by its group's place in this list, so every runner and gateway of
   * the cluster must be given the same one, in the same order.
   * @default [shardGroup]
   */
  readonly availableShardGroups?: ReadonlyArray<string>;
  /**
   * The address the other runners reach this one at: a pod's IP, a service
   * name.
   * @default the first non-internal IPv4 address of the machine
   */
  readonly host?: string;
  /**
   * The port runners talk to each other on.
   * @default 34431
   */
  readonly port?: number;
  /**
   * The address the runner listens on.
   * @default "0.0.0.0"
   */
  readonly listenHost?: string;
}

/** The settings of the runner being launched. */
export class RunnerConfig extends Context.Service<RunnerConfig, RunnerSettings>()(
  "alchemy/Cluster/RunnerConfig",
) {}

/**
 * The runner's settings, as a Layer.
 *
 * ### Configuring a runner
 * **Example:** Settings given as values
 * ```typescript
 * const Settings = Runner.layerSettings({
 *   databaseUrl: Redacted.make(databaseUrl),
 *   gatewayToken: Redacted.make(token),
 * });
 * ```
 *
 * @layer
 * @provides Cluster.RunnerConfig
 */
export const layerSettings = (settings: RunnerSettings): Layer.Layer<RunnerConfig> =>
  Layer.succeed(RunnerConfig, settings);

/**
 * The runner's settings, read with Effect's `Config`.
 *
 * ### Configuring a runner
 * **Example:** Settings read from the environment
 * ```typescript
 * const Settings = Runner.layerConfig(
 *   Config.all({
 *     databaseUrl: Config.Redacted("DATABASE_URL"),
 *     gatewayToken: Config.Redacted("GATEWAY_TOKEN"),
 *     shardGroup: Config.String("SHARD_GROUP").pipe(Config.withDefault("bank")),
 *   }),
 * );
 * ```
 *
 * @layer
 * @provides Cluster.RunnerConfig
 */
export const layerConfig = (
  settings: Config.Config<RunnerSettings>,
): Layer.Layer<RunnerConfig, Config.ConfigError> => Layer.effect(RunnerConfig, settings);
