/**
 * Run Effect Cluster runners you deploy yourself: a plain process, started
 * by your own pipeline (a Deployment, a compose file, a systemd unit), with
 * no Alchemy stack, no deploy and no environment variables of Alchemy's.
 *
 * Everything the runner needs arrives as a Layer. `Runner.layerSettings` gives it
 * its settings, and `Runner.launch` builds the Layers that host classes on
 * it (`Cluster.layerRunner`, which a Domain model is built on) and
 * runs the cluster until the process stops.
 *
 * @module
 */
import { NodeServices } from "@effect/platform-node";
import { PgClient } from "@effect/sql-pg";
import { RunnerAddress } from "effect/cluster";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { SqlClient } from "effect/sql/SqlClient";
import { RunnerHost } from "./Host.ts";
import { GATEWAY_PORT, RUNNER_PORT } from "./internal/Gateway.ts";
import { collectHosted, externalAddresses, launchHosted } from "./internal/Launch.ts";
import { migrate as migrateObjects } from "./internal/ObjectStorage.ts";
import {
  type ClusterStorage,
  withMigrations,
  migrations,
  withoutMigrations,
} from "./internal/Storage.ts";
import { RunnerConfig } from "./RunnerConfig.ts";

export { layerConfig, layerSettings, RunnerConfig, type RunnerSettings } from "./RunnerConfig.ts";

/** The runner was given settings it can't run with. */
export class InvalidSettings extends Data.TaggedError("Cluster.InvalidSettings")<{
  readonly message: string;
}> {}

/** The Layers given to {@link launch} hosted nothing. */
export class NothingHosted extends Data.TaggedError("Cluster.NothingHosted")<{
  readonly message: string;
}> {}

const run = <A, E, R>(hosts: Layer.Layer<A, E, R>, storage: ClusterStorage) =>
  Effect.gen(function* () {
    const config = yield* RunnerConfig;
    // A gateway whose token is empty would open to a request with an empty bearer.
    if (Redacted.value(config.gatewayToken) === "") {
      return yield* new InvalidSettings({ message: "gatewayToken must not be empty." });
    }
    const collected = yield* collectHosted;
    // What is built on the runner hands it its classes as it builds.
    yield* Layer.build(hosts).pipe(Effect.provideService(RunnerHost, collected.host));
    const hosted = yield* collected.hosted;
    if (hosted.length === 0) {
      return yield* new NothingHosted({
        message:
          "The Layers given to Runner.launch hosted no class: build them on `Cluster.layerRunner`.",
      });
    }
    const shardGroup = config.shardGroup ?? "default";
    const address = config.host ?? (yield* externalAddresses)[0] ?? "127.0.0.1";
    const port = config.port ?? RUNNER_PORT;
    return yield* launchHosted(hosted, yield* collected.launched, {
      runnerAddress: RunnerAddress.make(address, port),
      runnerListenAddress: RunnerAddress.make(config.listenHost ?? "0.0.0.0", port),
      shardGroup,
      assignedShardGroups: [shardGroup],
      availableShardGroups: config.availableShardGroups ?? [shardGroup],
      database: PgClient.layer({
        url: config.databaseUrl,
        maxConnections: config.databaseConnections,
      }),
      storage,
      gatewayToken: Redacted.value(config.gatewayToken),
      gatewayPort: config.gatewayPort ?? GATEWAY_PORT,
    });
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)),
  ) as Effect.Effect<never, unknown, Exclude<R, RunnerHost> | RunnerConfig>;

/**
 * Build `hosts`, the Layer that hosts classes on this runner (a Domain
 * model built on `Cluster.layerRunner`), and run the cluster until
 * the process stops: the runner joins the cluster, serves the gateway, and
 * runs every instance placed on it. It needs {@link RunnerConfig}.
 *
 * The runner creates the tables it needs as it starts, so its database user
 * needs DDL rights. To give it none, migrate with {@link migrate} from a job
 * that runs before the rollout, and launch with {@link launchWithoutMigrations}.
 *
 * ### Running a runner
 * **Example:** A Domain model's runner, as the entry of your own image
 * ```typescript
 * // runner.ts
 * const BankLive = Bank.layer(BankHandlers).pipe(
 *   Layer.provide(DomainCluster.layerEntities()),
 *   Layer.provide(Cluster.layerRunner("Bank")),
 * );
 *
 * Runner.launch(BankLive).pipe(
 *   Effect.provide(Runner.layerSettings({ databaseUrl, gatewayToken })),
 *   NodeRuntime.runMain,
 * );
 * ```
 *
 * @primitive
 */
export const launch = <A, E, R>(
  hosts: Layer.Layer<A, E, R>,
): Effect.Effect<never, unknown, Exclude<R, RunnerHost> | RunnerConfig> =>
  run(hosts, withMigrations);

/**
 * {@link launch} for a database that was migrated already: the runner never
 * creates a table, so its user needs `SELECT`, `INSERT`, `UPDATE` and
 * `DELETE` on the cluster's tables and nothing more. Run {@link migrate}
 * first, with a user that may create them, on the same version of the
 * package.
 *
 * ### Running without DDL rights
 * **Example:** A runner for a database a pre-deploy job migrated
 * ```typescript
 * Runner.launchWithoutMigrations(BankLive).pipe(
 *   Effect.provide(Runner.layerSettings({ databaseUrl: runnerUrl, gatewayToken })),
 *   NodeRuntime.runMain,
 * );
 * ```
 *
 * @primitive
 */
export const launchWithoutMigrations = <A, E, R>(
  hosts: Layer.Layer<A, E, R>,
): Effect.Effect<never, unknown, Exclude<R, RunnerHost> | RunnerConfig> =>
  run(hosts, withoutMigrations);

/** The database a {@link migrate} job connects to. */
export interface MigrateSettings {
  /** The Postgres URL of the cluster's database, for a user that may create tables. */
  readonly databaseUrl: Redacted.Redacted<string>;
}

/**
 * Create or update every table the cluster needs: Effect Cluster's messages
 * and runner registrations, and the model's objects. It returns once they
 * are current, and running it again changes nothing, so it fits a job that
 * runs before each rollout (an Argo CD PreSync hook, a Helm pre-upgrade
 * hook, a pipeline step).
 *
 * ### Migrating before a rollout
 * **Example:** The entry of a migration job
 * ```typescript
 * // migrate.ts
 * Runner.migrate({ databaseUrl: Redacted.make(ownerUrl) }).pipe(NodeRuntime.runMain);
 * ```
 *
 * @primitive
 */
export const migrate = (settings: MigrateSettings): Effect.Effect<void, unknown> =>
  Effect.gen(function* () {
    const sql = yield* Layer.build(
      PgClient.layer({ url: settings.databaseUrl, maxConnections: 1 }),
    ).pipe(Effect.map(Context.get(SqlClient)));
    yield* Layer.build(migrations).pipe(Effect.provideService(SqlClient, sql));
    yield* migrateObjects(sql);
  }).pipe(Effect.scoped);
