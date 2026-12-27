import {
  diffMigrations,
  migrationsAttrs,
  migrationsInputOf,
  runMigrations,
  stampedOf,
  withPgExecutor,
  type MigrationsInput,
} from "@alchemy.run/sql/Migrations";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { isAlchemyName, isRuntimeObjectName } from "./internal/archil.ts";
import {
  deletePostgresDatabase,
  ensurePostgresDatabase,
  findPostgresDatabaseByName,
  getPostgresDatabase,
  listPostgresDatabases,
  toConnection,
  type PostgresConnection,
} from "./internal/postgres.ts";
import type { Providers } from "./Providers.ts";

export { PostgresDatabaseUnexpectedResponse } from "./internal/postgres.ts";

export interface PostgresDatabaseProps {
  /**
   * Database name, unique among your Archil Postgres databases: 1-63
   * letters, digits, `-` or `_`. If omitted, a unique name is generated
   * from the stack, stage, and logical ID. Changing it replaces the
   * database.
   */
  name?: string;
  /**
   * SQL migrations to apply on deploy. Accepts a directory path, a
   * `Drizzle.Schema` resource, or `{ dir, table?, drizzleSchema?, drizzleTable? }`.
   *
   * Bookkeeping lives in Alchemy's `__alchemy_migrations` table. A database
   * previously migrated by drizzle-kit or Prisma is adopted by a one-way
   * conversion on first deploy.
   *
   * History is forward-only and linear. A new file must sort after every
   * applied one, or the deploy fails with `NonLinearMigrationHistoryError`;
   * an edited or deleted applied file fails with
   * `RewrittenMigrationHistoryError`. See
   * [Migrations](https://alchemy.run/sql/effect-sql/migrations#change-migration-history-safely).
   */
  migrations?: MigrationsInput;
}

export interface PostgresDatabaseAttributes extends PostgresConnection {
  /** Directory containing migration files, if configured. */
  migrationsDir: string | undefined;
  /** Table used to track applied migrations, if configured. */
  migrationsTable: string | undefined;
  /** Content hashes for the last applied migration files. */
  migrationsHashes: Record<string, string>;
}

export type PostgresDatabase = Resource<
  "Archil.PostgresDatabase",
  PostgresDatabaseProps,
  PostgresDatabaseAttributes,
  never,
  Providers,
  PostgresDatabaseLookup
>;

/**
 * Props for {@link PostgresDatabase.lookup}: find a database this stack
 * doesn't manage by its name.
 */
export interface PostgresDatabaseLookup {
  /** Database name. */
  name: string;
}

/**
 * A serverless Postgres database, run by Archil as an
 * [app](https://docs.archil.com/apps/introduction) on a disk of its own.
 * It pauses after a while without connections and the next connection
 * wakes it, with the same hostname and data. Compute is billed only while
 * it is active; storage is billed while it is paused too.
 *
 * Connect with any Postgres driver through `connectionString`, which
 * verifies the server's certificate.
 *
 * Archil has no tags, so Alchemy owns a database through its generated
 * name. A database with a fixed `name` that already exists is adopted only
 * with `--adopt`.
 *
 * :::caution
 * Archil can't rename a database, so changing `name` replaces it, and
 * destroying a database deletes its data.
 * :::
 * @see https://docs.archil.com/apps/postgres
 *
 * ### Creating a Database
 * **Example:** A Postgres database
 * ```typescript
 * export const Db = Archil.PostgresDatabase("Db", {});
 * ```
 *
 * **Example:** With a fixed name
 * ```typescript
 * export const Db = Archil.PostgresDatabase("Db", { name: "orders" });
 * ```
 *
 * ### Migrations
 * Point `migrations` at a folder of `.sql` files (or a `Drizzle.Schema`).
 * Alchemy connects over the database's TLS endpoint and applies the
 * pending files in order on each deploy.
 *
 * **Example:** Apply migrations from a directory
 * ```typescript
 * export const Db = Archil.PostgresDatabase("Db", {
 *   migrations: "./migrations",
 * });
 * ```
 *
 * ### Looking up an existing database
 * `PostgresDatabase.lookup` references a database Alchemy doesn't manage
 * (created in the Archil console or by another stack). It is read during
 * plan/deploy, never created, updated or deleted.
 *
 * **Example:** Reference a database by name
 * ```typescript
 * const orders = Archil.PostgresDatabase.lookup({ name: "orders" });
 * ```
 *
 * @resource
 * @product Postgres
 */
export const PostgresDatabase = Resource<PostgresDatabase>("Archil.PostgresDatabase");

/** Database names: letters, digits, `-` and `_`, at most 63 characters. */
const databaseName = (id: string, name: string | undefined) =>
  name ? Effect.succeed(name) : createPhysicalName({ id, maxLength: 63, delimiter: "-" });

/** Observe a database by its known id, falling back to its name. */
const observeDatabase = Effect.fn(function* (name: string, instanceId: string | undefined) {
  return (
    (instanceId ? yield* getPostgresDatabase(instanceId) : undefined) ??
    (yield* findPostgresDatabaseByName(name))
  );
});

/** The `pg` connection Alchemy runs migrations over. */
const clientConfig = (attrs: PostgresConnection) => ({
  host: attrs.host,
  port: attrs.port,
  database: attrs.database,
  user: attrs.username,
  password: Redacted.value(attrs.password),
  ssl: { servername: attrs.host },
});

const noMigrations = {
  migrationsDir: undefined,
  migrationsTable: undefined,
  migrationsHashes: {},
};

export const PostgresDatabaseProvider = () =>
  Provider.effect(
    PostgresDatabase,
    Effect.gen(function* () {
      return {
        stables: ["instanceId", "name", "host", "port", "database", "username", "createdAt"],
        list: Effect.fn(function* () {
          // Databases a CreatePostgresDatabase binding created carry its
          // owner prefix, so `pnpm nuke` finds those too.
          const instances = yield* listPostgresDatabases();
          const databases = yield* Effect.forEach(
            instances.filter(
              (instance) => isAlchemyName(instance.name) || isRuntimeObjectName(instance.name),
            ),
            (instance) => getPostgresDatabase(instance.id),
            { concurrency: 4 },
          );
          return yield* Effect.forEach(
            databases.filter((instance) => instance !== undefined),
            (instance) =>
              toConnection(instance).pipe(Effect.map((attrs) => ({ ...attrs, ...noMigrations }))),
          );
        }),
        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news)) return undefined;
          const name = output?.name ?? (yield* databaseName(id, olds?.name));
          // No rename API.
          if (news.name !== undefined && news.name !== name) {
            return { action: "replace" } as const;
          }
          if (yield* diffMigrations({ news, output })) {
            return { action: "update" } as const;
          }
          return undefined;
        }),
        lookup: Effect.fn(function* ({ name }) {
          const instance = yield* findPostgresDatabaseByName(name);
          if (!instance) return undefined;
          return { ...(yield* toConnection(instance)), ...noMigrations };
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const name = output?.name ?? (yield* databaseName(id, olds?.name));
          const instance = yield* observeDatabase(name, output?.instanceId);
          if (!instance) return undefined;
          const attrs = {
            ...(yield* toConnection(instance)),
            migrationsDir: output?.migrationsDir,
            migrationsTable: output?.migrationsTable,
            migrationsHashes: output?.migrationsHashes ?? {},
          };
          // A generated name carries this resource's instance suffix, so a
          // database with that name is ours even when state was lost. A
          // fixed name may belong to anyone.
          if (output === undefined && olds?.name !== undefined && !isAlchemyName(instance.name)) {
            return Unowned(attrs);
          }
          return attrs;
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const name = output?.name ?? (yield* databaseName(id, news.name));

          // Observe
          let instance = yield* observeDatabase(name, output?.instanceId);

          // Ensure — the create answers with the secrets, and tolerates a
          // concurrent create of the same name.
          if (!instance) {
            yield* session.note(`Creating Postgres database ${name}...`);
            instance = yield* ensurePostgresDatabase(name);
          }
          const attrs = yield* toConnection(instance);

          // Sync schema. The first connection waits while the database
          // starts, so migrations need no readiness wait.
          const migrationsInput = migrationsInputOf(news);
          const run = migrationsInput
            ? yield* runMigrations({
                input: migrationsInput,
                stamped: stampedOf(output),
                withExecutor: (apply) => withPgExecutor(clientConfig(attrs), apply),
              })
            : undefined;

          return {
            ...attrs,
            ...migrationsAttrs({ input: migrationsInput, run, output }),
          };
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* deletePostgresDatabase(output.instanceId);
        }),
      };
    }),
  );
