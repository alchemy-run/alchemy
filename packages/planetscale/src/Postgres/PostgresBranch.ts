import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import {
  type BaseBranchAttributes,
  type BaseBranchProps,
  type BranchSettingsHooks,
  makeBranchProvider,
} from "../Branch.ts";
import type { Providers } from "../Providers.ts";
import type { PostgresClusterSize } from "./PostgresClusterSize.ts";
import type { PostgresDatabase } from "./PostgresDatabase.ts";
import { runPostgresImports, runPostgresMigrations } from "./PostgresMigrations.ts";
import {
  diffParameters,
  fetchPostgresParameters,
  syncPostgresParameters,
  type PostgresParameters,
} from "./PostgresParameters.ts";

/**
 * Properties for creating or updating a {@link PostgresBranch}.
 */
export interface PostgresBranchProps extends BaseBranchProps {
  /**
   * The Postgres database. Either a string database name or a
   * {@link PostgresDatabase} resource.
   */
  database: string | PostgresDatabase;

  /**
   * PostgreSQL cluster size for the branch. Required if `backupId` is provided.
   * Short NAS sizes are expanded using the parent branch's region and CPU
   * architecture (e.g. `"PS_DEV"` off an ARM parent becomes `"PS_DEV_AWS_ARM"`). Metal
   * requires the full SKU (e.g. `"M1_10_AWS_ARM_D_METAL_10"`).
   */
  clusterSize?: PostgresClusterSize;

  /**
   * Total number of replicas for the branch. `0` creates or converges the
   * branch to non-HA/single-node; `2+` enables HA.
   */
  replicas?: number;

  /**
   * Parent branch — either a string name or another {@link PostgresBranch}.
   * @default "main"
   */
  parentBranch?: string | PostgresBranch;

  /**
   * Cluster configuration parameters for the branch, grouped by namespace
   * (`pgconf`, `pgbouncer`, `patroni`).
   *
   * Updates are upsert-only: only parameters listed here are modified, and
   * removing a key leaves it at its current value in PlanetScale until
   * explicitly set to a new value. Parameters whose effective value already
   * matches (including defaults when unset) are skipped.
   *
   * @see {@link PostgresParameters}
   */
  parameters?: PostgresParameters;
}

/**
 * Output attributes of a deployed {@link PostgresBranch}.
 */
export interface PostgresBranchAttributes extends BaseBranchAttributes {
  /**
   * Live value of each cluster parameter declared in `parameters`, grouped by
   * namespace. Absent when `parameters` is not set.
   */
  parameters?: Record<string, Record<string, string>>;
}

/**
 * A PlanetScale branch of a {@link PostgresDatabase}. For MySQL branches
 * use {@link MySQLBranch} instead.
 *
 * ### Creating a Branch
 * **Example:** Branch from main
 * ```typescript
 * const branch = yield* Planetscale.PostgresBranch("Feature123", {
 *   database: "my-db",
 *   parentBranch: "main",
 * });
 * ```
 *
 * **Example:** Branch from a PostgresDatabase resource
 * ```typescript
 * const db = yield* Planetscale.PostgresDatabase("MyDb", { clusterSize: "PS_10" });
 * const branch = yield* Planetscale.PostgresBranch("Feature456", {
 *   database: db,
 *   parentBranch: "main",
 * });
 * ```
 *
 * ### Migrations and seed data
 * **Example:** Apply migrations on a branch
 * ```typescript
 * const branch = yield* Planetscale.PostgresBranch("Feature123", {
 *   database: db,
 *   parentBranch: "main",
 *   migrationsDir: "./migrations",
 *   importFiles: ["./seed.sql"],
 * });
 * ```
 */
export type PostgresBranch = Resource<
  "Planetscale.PostgresBranch",
  PostgresBranchProps,
  PostgresBranchAttributes,
  never,
  Providers,
  PostgresBranchLookup
>;

/**
 * Props for {@link PostgresBranch.lookup}: find a Postgres branch this
 * stack doesn't manage by its database and name.
 */
export interface PostgresBranchLookup {
  /** Database name. */
  database: string;
  /** Branch name. */
  name: string;
}

/**
 * A branch of a PlanetScale Postgres database.
 *
 * ### Looking up an existing Postgres branch
 * `PostgresBranch.lookup` references a Postgres branch Alchemy doesn't manage (created in
 * the PlanetScale dashboard or by another stack). It is read during
 * plan/deploy, never created, updated or deleted.
 *
 * **Example:** Reference an existing branch
 * ```typescript
 * const main = Planetscale.PostgresBranch.lookup({ database: "app", name: "main" });
 * ```
 *
 * ### Cluster parameters
 * Pass `parameters` to configure PostgreSQL (`pgconf`), local PgBouncer
 * (`pgbouncer`), or Patroni (`patroni`) settings on the branch. Updates are
 * upsert-only: removing a key from `parameters` leaves it at its current value
 * in PlanetScale until explicitly set to a new value.
 *
 * **Example:** Tune PostgreSQL and PgBouncer parameters on a branch
 * ```typescript
 * const branch = yield* Planetscale.PostgresBranch("Staging", {
 *   database: db,
 *   parentBranch: "main",
 *   parameters: {
 *     pgconf: {
 *       max_connections: "200",
 *       work_mem: "16MB",
 *     },
 *     pgbouncer: {
 *       default_pool_size: "50",
 *     },
 *   },
 * });
 * ```
 *
 * @resource
 */
export const PostgresBranch = Resource<PostgresBranch>("Planetscale.PostgresBranch");

/**
 * Cluster parameters: only those declared in `parameters` are read, synced
 * and kept in state. Without `parameters` no parameter API is called.
 */
const parameterSettings: BranchSettingsHooks = {
  drifted: (news: PostgresBranchProps, output: PostgresBranchAttributes | undefined) =>
    output?.parameters !== undefined &&
    diffParameters(output.parameters, news.parameters) !== undefined,
  read: ({ organization, database, live, olds, output }) =>
    !olds?.parameters
      ? Effect.succeed({})
      : !live.ready
        ? Effect.succeed({ parameters: output?.parameters })
        : fetchPostgresParameters(organization, database, live.name, olds.parameters).pipe(
            Effect.map((parameters) => ({ parameters })),
          ),
  sync: ({ news, ...target }) =>
    news.parameters
      ? syncPostgresParameters({ ...target, desired: news.parameters }).pipe(
          Effect.map((parameters) => ({ parameters })),
        )
      : Effect.succeed({}),
};

export const PostgresBranchProvider = () =>
  makeBranchProvider({
    resource: PostgresBranch,
    expectedKind: "postgresql",
    engineLabel: "PostgresBranch",
    runners: {
      runMigrations: runPostgresMigrations,
      runImports: runPostgresImports,
    },
    settings: parameterSettings,
  });
