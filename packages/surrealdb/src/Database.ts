import {
  diffMigrations,
  makeStatementExecutor,
  migrationAttributesOf,
  MigrationError,
  migrationError,
  migrationsAttrs,
  migrationsInputOf,
  runMigrations,
  stampedOf,
  type MigrationAttributes,
  type MigrationsInput,
  type Rows,
} from "@alchemy.run/sql/Migrations";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import type { ClusterRef } from "./Cluster.ts";
import {
  databaseExists,
  define,
  identifier,
  isConflict,
  openSession,
  physicalName,
  query,
  type Session,
} from "./internal/Sql.ts";
import type { Providers } from "./Providers.ts";

export interface DatabaseProps {
  /**
   * The cluster that holds the database: a `Cluster`, a reference to one, a
   * lookup, or its attributes. Changing the cluster replaces the database and
   * deletes its data.
   */
  cluster: ClusterRef;
  /**
   * Namespace the database is in. It is defined if it does not exist, and
   * kept when the database is deleted, because other databases may use it.
   * Changing it replaces the database and deletes its data.
   */
  namespace: string;
  /**
   * Database name, unique within the namespace. If omitted, a unique name is
   * generated from the stack, stage, and logical ID. Changing it replaces the
   * database and deletes its data.
   */
  name?: string;
  /**
   * SurrealQL migrations to apply on deploy: a directory of `.surql` or `.sql`
   * files, or `{ dir, table? }`. Each file runs once, in one transaction with
   * its row in Alchemy's `__alchemy_migrations` table.
   *
   * History is forward-only: a new file must sort after every applied one,
   * and editing or deleting an applied file fails the deploy.
   */
  migrations?: Exclude<MigrationsInput, { out: string }>;
}

/** What another resource needs to reach a database. A `Database` satisfies it. */
export interface DatabaseRef {
  /** Cluster that holds the database. */
  cluster: ClusterRef;
  /** Namespace name. */
  namespace: string;
  /** Database name. */
  name: string;
}

export interface DatabaseAttributes extends DatabaseRef, MigrationAttributes {
  /** WebSocket URL for SurrealDB clients (`wss://<hostname>/rpc`). */
  endpoint: string;
  /** HTTPS URL for SurrealDB clients (`https://<hostname>/rpc`), for hosts that keep no connection open. */
  httpEndpoint: string;
}

export interface Database extends Resource<
  "Surrealdb.Database",
  DatabaseProps,
  DatabaseAttributes,
  never,
  Providers
> {}

/**
 * A database on a SurrealDB {@link Cluster}. Applications sign in to it with
 * a {@link User}.
 *
 * A deploy opens the cluster with an owner token that lasts ten minutes and
 * is never stored. Getting one is a read of the Cloud API, so a personal
 * access token is enough to deploy a database on a cluster that exists.
 *
 * :::caution
 * Destroying a database deletes its data, and so does changing its
 * `cluster`, `namespace` or `name`. Its namespace stays.
 * :::
 *
 * ### Creating a Database
 * **Example:** A database on a new cluster
 * ```typescript
 * const cluster = yield* Surrealdb.Cluster("Cluster");
 * const db = yield* Surrealdb.Database("Db", { cluster, namespace: "app" });
 * ```
 *
 * **Example:** Choose the name
 * ```typescript
 * const db = yield* Surrealdb.Database("Db", { cluster, namespace: "app", name: "main" });
 * ```
 *
 * ### Migrations
 * Point `migrations` at a folder of `.surql` files. Each deploy runs the new
 * ones, in order. A file may be wrapped in one `BEGIN` … `COMMIT`; any other
 * top-level `BEGIN`, `COMMIT`, `CANCEL` or `USE` is refused.
 *
 * **Example:** Apply SurrealQL files
 * ```typescript
 * const db = yield* Surrealdb.Database("Db", {
 *   cluster,
 *   namespace: "app",
 *   migrations: "./migrations",
 * });
 * ```
 *
 * **Example:** Use a different history table
 * ```typescript
 * const db = yield* Surrealdb.Database("Db", {
 *   cluster,
 *   namespace: "app",
 *   migrations: { dir: "./migrations", table: "schema_migrations" },
 * });
 * ```
 *
 * ### Connecting to a Database
 * **Example:** Create a user for an application
 * ```typescript
 * const user = yield* Surrealdb.User("App", { database: db, roles: ["EDITOR"] });
 * ```
 *
 * @resource
 * @product Database
 */
export const Database = Resource<Database>("Surrealdb.Database");

/** Whether two references name the same database. */
export const sameDatabase = (a: DatabaseRef, b: DatabaseRef) =>
  a.cluster.clusterId === b.cluster.clusterId && a.namespace === b.namespace && a.name === b.name;

/** One database, as the shared migration engine runs SurrealQL on it. */
const migrationExecutor = (session: Session, client: HttpClient.HttpClient) =>
  makeStatementExecutor({
    dialect: "surrealql",
    batch: "transaction",
    execute: (sql) =>
      query(session, sql).pipe(
        Effect.map((results) => (results.at(-1) ?? []) as Rows),
        Effect.mapError(
          (cause) =>
            new MigrationError({
              message: migrationError("SurrealQL")(cause).message,
              cause,
              conflict: isConflict(cause),
            }),
        ),
        Effect.provideService(HttpClient.HttpClient, client),
      ),
  });

const toAttributes = (
  { cluster: { organization, clusterId, hostname }, namespace, name }: DatabaseRef,
  migrations: MigrationAttributes,
): DatabaseAttributes => ({
  cluster: { organization, clusterId, hostname },
  namespace,
  name,
  endpoint: `wss://${hostname}/rpc`,
  httpEndpoint: `https://${hostname}/rpc`,
  ...migrations,
});

export const DatabaseProvider = () =>
  Provider.succeed(Database, {
    stables: ["cluster", "namespace", "name", "endpoint", "httpEndpoint"],

    diff: Effect.fn(function* ({ news, output }) {
      if (!isResolved(news) || output === undefined) return undefined;
      const target = { ...news, name: news.name ?? output.name };
      if (!sameDatabase(target, output)) return { action: "replace" } as const;
      if (yield* diffMigrations({ news, output, dialect: "surrealql" })) {
        return { action: "update" } as const;
      }
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const target = output ?? olds;
      if (target?.cluster === undefined) return undefined;
      const { cluster, namespace } = target;
      const name = output?.name ?? (yield* physicalName(id, olds?.name));
      // `NotFound` here is the cluster itself: its databases went with it.
      const exists = yield* openSession(cluster).pipe(
        Effect.flatMap((session) => databaseExists(session, namespace, name)),
        Effect.catchTag("NotFound", () => Effect.succeed(false)),
      );
      if (!exists) return undefined;
      const attributes = toAttributes({ cluster, namespace, name }, migrationAttributesOf(output));
      // Only an explicit name can be another owner's.
      return output !== undefined || olds?.name === undefined ? attributes : Unowned(attributes);
    }),

    reconcile: Effect.fn(function* ({ id, news, output, session: progress }) {
      const { cluster, namespace } = news;
      const name = news.name ?? output?.name ?? (yield* physicalName(id, undefined));
      const target = { cluster, namespace, name };
      // A replaced cluster reaches this database as an update: what the old
      // cluster had applied says nothing about the new one.
      const current = output && sameDatabase(output, target) ? output : undefined;

      // Observe
      const session = yield* openSession(cluster);
      const exists = yield* databaseExists(session, namespace, name);

      // Ensure
      if (!exists) {
        yield* progress.note(`Defining database ${namespace}/${name}...`);
        yield* define(session, `DEFINE NAMESPACE IF NOT EXISTS ${identifier(namespace)};`);
        yield* define(
          { ...session, namespace },
          `DEFINE DATABASE IF NOT EXISTS ${identifier(name)};`,
        );
      }

      // Sync the schema.
      const input = migrationsInputOf(news);
      const run =
        input &&
        (yield* runMigrations({
          input,
          stamped: stampedOf(current),
          dialect: "surrealql",
          withExecutor: (apply) =>
            Effect.flatMap(HttpClient.HttpClient, (client) =>
              apply(migrationExecutor({ ...session, namespace, database: name }, client)),
            ),
        }));

      return toAttributes(target, migrationsAttrs({ input, run, output: current }));
    }),

    delete: Effect.fn(function* ({ output: { cluster, namespace, name } }) {
      yield* Effect.gen(function* () {
        const session = yield* openSession(cluster);
        // `IF EXISTS` alone would select, and so create, a missing namespace.
        if (!(yield* databaseExists(session, namespace, name))) return;
        yield* define({ ...session, namespace }, `REMOVE DATABASE IF EXISTS ${identifier(name)};`);
      }).pipe(Effect.catchTag("NotFound", () => Effect.void));
    }),

    // No `list`: enumerating databases would open every cluster of the
    // organization as its owner. Nuke removes them with their cluster.
  });
