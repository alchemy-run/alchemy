import {
  diffMigrations,
  migrationsAttrs,
  migrationsInputOf,
  runMigrations,
  stampedOf,
  withPgExecutor,
  type MigrationsInput,
} from "@alchemy.run/sql/Migrations";
import * as archil from "@distilled.cloud/archil";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { isAlchemyName } from "./internal/archil.ts";
import type { Providers } from "./Providers.ts";

/** The app id Archil's catalog lists Postgres under. */
const APP = "postgres";

/** Archil serves every database's TLS endpoint on port 443. */
const PORT = 443;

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
   * `Drizzle.Schema` resource, or `{ dir, table? }`.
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

export interface PostgresDatabaseAttributes {
  /** App instance id (`app-…`). */
  instanceId: string;
  /** Database name. */
  name: string;
  /** TLS hostname to connect to. */
  host: string;
  /** Port to connect to. Always `443`. */
  port: number;
  /** Name of the Postgres database to connect to. */
  database: string;
  /** Postgres user. */
  username: string;
  /** Password of the Postgres user. */
  password: Redacted.Redacted<string>;
  /**
   * A `postgresql://` URL with the password, for any Postgres driver. It
   * sets `sslmode=verify-full`, so the driver checks the server's
   * certificate.
   */
  connectionString: Redacted.Redacted<string>;
  /** When the database was created (ISO 8601). */
  createdAt: string;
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

/** Archil answered without a connection detail the database needs. */
export class PostgresDatabaseUnexpectedResponse extends Data.TaggedError(
  "Archil.PostgresDatabaseUnexpectedResponse",
)<{
  readonly message: string;
}> {}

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

const reveal = (value: string | Redacted.Redacted<string> | undefined) =>
  value === undefined ? undefined : typeof value === "string" ? value : Redacted.value(value);

type ConnectionAttributes = Omit<
  PostgresDatabaseAttributes,
  "migrationsDir" | "migrationsTable" | "migrationsHashes"
>;

/** Map an app instance, read with its secrets, to attributes. */
const toAttributes = Effect.fn(function* (instance: archil.AppInstance) {
  const host = reveal(instance.outputs.host);
  const database = reveal(instance.outputs.database);
  const username = reveal(instance.outputs.username);
  const password = reveal(instance.outputs.password);
  if (!host || !database || !username || password === undefined) {
    return yield* new PostgresDatabaseUnexpectedResponse({
      message: `Archil returned Postgres database ${instance.id} without its host, database, username or password`,
    });
  }
  return {
    instanceId: instance.id,
    name: instance.name ?? instance.id,
    host,
    port: PORT,
    database,
    username,
    password: Redacted.make(password),
    connectionString: Redacted.make(
      `postgresql://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${host}:${PORT}/${encodeURIComponent(database)}?sslmode=verify-full`,
    ),
    createdAt: instance.created_at,
  } satisfies ConnectionAttributes;
});

/** Get a database with its secrets, or `undefined` when it is gone. */
const getDatabase = (instanceId: string) =>
  archil.getAppInstance({ instance_id: instanceId, include_secrets: true }).pipe(
    Effect.map(({ data }) => data),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

/** Find a database by name, with its secrets. */
const findDatabaseByName = Effect.fn(function* (name: string) {
  const { data } = yield* archil.listAppInstancesOfApp({ app: APP });
  const found = data.instances.find((instance) => instance.name === name);
  return found ? yield* getDatabase(found.id) : undefined;
});

/** Observe a database by its known id, falling back to its name. */
const observeDatabase = Effect.fn(function* (name: string, instanceId: string | undefined) {
  return (
    (instanceId ? yield* getDatabase(instanceId) : undefined) ?? (yield* findDatabaseByName(name))
  );
});

/** The `pg` connection Alchemy runs migrations over. */
const clientConfig = (attrs: ConnectionAttributes) => ({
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
          const { data } = yield* archil.listAppInstancesOfApp({ app: APP });
          const databases = yield* Effect.forEach(
            data.instances.filter((instance) => isAlchemyName(instance.name)),
            (instance) => getDatabase(instance.id),
            { concurrency: 4 },
          );
          return yield* Effect.forEach(
            databases.filter((instance) => instance !== undefined),
            (instance) =>
              toAttributes(instance).pipe(Effect.map((attrs) => ({ ...attrs, ...noMigrations }))),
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
          const instance = yield* findDatabaseByName(name);
          if (!instance) return undefined;
          return { ...(yield* toAttributes(instance)), ...noMigrations };
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const name = output?.name ?? (yield* databaseName(id, olds?.name));
          const instance = yield* observeDatabase(name, output?.instanceId);
          if (!instance) return undefined;
          const attrs = {
            ...(yield* toAttributes(instance)),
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

          // Ensure — the create answers with the secrets. A concurrent
          // create of the same name conflicts; observe the winner.
          if (!instance) {
            yield* session.note(`Creating Postgres database ${name}...`);
            instance = yield* archil.createAppInstance({ app: APP, name }).pipe(
              Effect.map(({ data }) => data),
              Effect.catchTag("Conflict", () => findDatabaseByName(name)),
            );
            if (!instance) {
              return yield* new PostgresDatabaseUnexpectedResponse({
                message: `Archil reported a conflict creating Postgres database ${name}, but no database has that name`,
              });
            }
          }
          const attrs = yield* toAttributes(instance);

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
          yield* archil
            .deleteAppInstance({ instance_id: output.instanceId })
            .pipe(Effect.catchTag("NotFound", () => Effect.void));
        }),
      };
    }),
  );
