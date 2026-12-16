import {
  diffMigrations,
  makeStatementExecutor,
  MigrationError,
  migrationError,
  migrationsAttrs,
  migrationsInputOf,
  runMigrations,
  stampedOf,
  type MigrationsInput,
} from "@alchemy.run/sql/Migrations";
import * as Mcp from "@distilled.cloud/motherduck/mcp";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { rowsOf, sqlIdentifier, sqlString } from "./internal/Sql.ts";
import type { Providers } from "./Providers.ts";

/** A database vanished right after its create. */
export class DatabaseUnavailable extends Data.TaggedError("DatabaseUnavailable")<{
  readonly database: string;
  readonly message: string;
}> {}

export interface DatabaseProps {
  /**
   * Database name, unique among the databases of the deploying user. Names
   * match whatever their letter case, hold at most 254 characters, and
   * cannot contain a period. If omitted, a unique name is generated from
   * the stack, stage, and logical ID. Changing it replaces the database.
   */
  name?: string;
  /**
   * Create a transient database: cheaper storage with a shorter failsafe
   * period, for data that can be rebuilt. It cannot be changed afterwards,
   * so changing it replaces the database.
   * @default false
   */
  transient?: boolean;
  /**
   * Days MotherDuck keeps automatic snapshots of the database. Business
   * plan only; other plans refuse a value that differs from the plan's.
   * When omitted, the stored value is left alone, which is the plan
   * default on a new database.
   */
  snapshotRetentionDays?: number;
  /**
   * SQL migrations to apply on deploy. Accepts a directory path, a
   * `Drizzle.Schema` resource, or `{ dir, table? }`.
   *
   * Bookkeeping lives in Alchemy's `__alchemy_migrations` table, in the
   * database's `main` schema.
   *
   * History is forward-only and linear. A new file must sort after every
   * applied one, or the deploy fails with `NonLinearMigrationHistoryError`;
   * an edited or deleted applied file fails with
   * `RewrittenMigrationHistoryError`. Renaming an applied file without
   * changing its contents keeps it applied. See
   * [Migrations](https://alchemy.run/sql/effect-sql/migrations#change-migration-history-safely).
   */
  migrations?: MigrationsInput;
}

export interface DatabaseAttributes {
  /** Database name. */
  name: string;
  /** UUID of the database. */
  id: string;
  /** Connection string for DuckDB clients: `md:<name>`. */
  url: string;
  /** Whether the database is transient. */
  transient: boolean;
  /** Days automatic snapshots are kept. */
  snapshotRetentionDays: number;
  /** Directory containing migration files, if configured. */
  migrationsDir: string | undefined;
  /** Table used to track applied migrations, if configured. */
  migrationsTable: string | undefined;
  /** Content hashes for the last applied migration files. */
  migrationsHashes: Record<string, string>;
}

export type Database = Resource<
  "MotherDuck.Database",
  DatabaseProps,
  DatabaseAttributes,
  never,
  Providers
>;

/**
 * A MotherDuck database: a DuckDB database stored in MotherDuck. It belongs
 * to the user of the deploying token. Give others read access with a
 * {@link Share}.
 * @see https://motherduck.com/docs/sql-reference/motherduck-sql-reference/create-database/
 *
 * ### Creating a Database
 * **Example:** A database with a generated name
 * ```typescript
 * const db = yield* MotherDuck.Database("Warehouse", {});
 * ```
 *
 * **Example:** A named database that keeps a week of snapshots
 * ```typescript
 * const db = yield* MotherDuck.Database("Warehouse", {
 *   name: "warehouse",
 *   snapshotRetentionDays: 7,
 * });
 * ```
 *
 * **Example:** A transient database for data that can be rebuilt
 * ```typescript
 * const scratch = yield* MotherDuck.Database("Scratch", { transient: true });
 * ```
 *
 * ### Migrations
 * Point `migrations` at a folder of `.sql` files (or a `Drizzle.Schema`).
 * Pending migrations are applied in order on each deploy, each file in one
 * transaction together with its bookkeeping row; DuckDB rolls back DDL, so
 * a failed file leaves nothing behind.
 *
 * Migrations run over MotherDuck's remote MCP server with the deploying
 * token, so they need no DuckDB client and no network route. That server
 * stops a request after 55 seconds, and one migration file is one request:
 * split a long backfill over several files. It also returns at most 2,000
 * rows and 50 KB per result, which caps the history at a few hundred
 * migrations; a deploy that would read a cut-off history fails instead of
 * guessing.
 *
 * **Example:** Apply migrations from a directory
 * ```typescript
 * const db = yield* MotherDuck.Database("Warehouse", {
 *   migrations: "./migrations",
 * });
 * ```
 *
 * **Example:** Keep the history in your own table
 * ```typescript
 * const db = yield* MotherDuck.Database("Warehouse", {
 *   migrations: { dir: "./migrations", table: "schema_migrations" },
 * });
 * ```
 *
 * ### Deleting a Database
 * A database is dropped with its stack, and its data with it. MotherDuck
 * refuses to drop a database that still has shares; a {@link Share}
 * declared in the same stack is dropped first. Keep a database that holds
 * data you can't rebuild with `RemovalPolicy.retain()`.
 *
 * **Example:** A database that outlives the stack
 * ```typescript
 * import * as RemovalPolicy from "alchemy/RemovalPolicy";
 *
 * const db = yield* MotherDuck.Database("Warehouse", {
 *   name: "warehouse",
 * }).pipe(RemovalPolicy.retain());
 * ```
 *
 * ### Declaring a Database that already exists
 * MotherDuck has no tags, so Alchemy can't tell who created a database.
 * One that already exists under a `name` you chose is only taken over with
 * `--adopt` or `adopt(true)`.
 *
 * **Example:** Take over an existing database
 * ```typescript
 * const db = yield* MotherDuck.Database("Warehouse", {
 *   name: "warehouse",
 * }).pipe(adopt(true));
 * ```
 *
 * @resource
 * @product Database
 */
export const Database = Resource<Database>("MotherDuck.Database");

const databaseName = (id: string, name: string | undefined) =>
  name
    ? Effect.succeed(name)
    : createPhysicalName({ id, lowercase: true, maxLength: 63, delimiter: "_" });

/** The deploying user's database with this name, whatever its letter case. */
const observe = (name: string) =>
  // `query` needs a database to run in; `queryRw` does not.
  Mcp.queryRw({
    sql: `select name, uuid::varchar as id, transient, datepart('day', historical_snapshot_retention) as days from md_information_schema.databases where lower(name) = lower(${sqlString(name)})`,
  }).pipe(
    Effect.map((result) => {
      const [row] = rowsOf(result);
      return (
        row && {
          name: String(row.name),
          id: String(row.id),
          url: `md:${String(row.name)}`,
          transient: row.transient === true,
          snapshotRetentionDays: Number(row.days),
        }
      );
    }),
  );

export const DatabaseProvider = () =>
  Provider.succeed(Database, {
    stables: ["name", "id", "url", "transient"],
    // No `list`: nothing marks a database as made by Alchemy, so listing
    // would hand every database the user owns to an account-wide teardown.
    diff: Effect.fn(function* ({ id, olds, news, output }) {
      if (!isResolved(news)) return undefined;
      const name = output?.name ?? (yield* databaseName(id, olds?.name));
      if (news.name !== undefined && news.name.toLowerCase() !== name.toLowerCase()) {
        return { action: "replace" } as const;
      }
      if ((news.transient ?? false) !== (output?.transient ?? olds?.transient ?? false)) {
        return { action: "replace", deleteFirst: news.name !== undefined } as const;
      }
      if (yield* diffMigrations({ news, output })) {
        return { action: "update" } as const;
      }
    }),
    read: Effect.fn(function* ({ id, olds, output, previous }) {
      const name = output?.name ?? (yield* databaseName(id, olds?.name));
      const db = yield* observe(name);
      if (!db) return undefined;
      const attrs: DatabaseAttributes = {
        ...db,
        migrationsDir: output?.migrationsDir,
        migrationsTable: output?.migrationsTable,
        migrationsHashes: output?.migrationsHashes ?? {},
      };
      // No tags: a database found under a name the user chose, with no
      // state, may be someone's own work — unless it is the generation a
      // delete-first replacement is about to free.
      const ours =
        output !== undefined ||
        olds?.name === undefined ||
        previous?.name.toLowerCase() === db.name.toLowerCase();
      return ours ? attrs : Unowned(attrs);
    }),
    reconcile: Effect.fn(function* ({ id, news, output, session }) {
      const name = output?.name ?? (yield* databaseName(id, news.name));
      const quoted = yield* sqlIdentifier("Database", name);

      // Observe
      let db = yield* observe(name);

      // Ensure. `IF NOT EXISTS` makes a create that raced another a no-op.
      if (!db) {
        yield* session.note(`Creating database ${name}...`);
        yield* Mcp.queryRw({
          sql: `CREATE DATABASE IF NOT EXISTS ${quoted}${news.transient ? " (TRANSIENT)" : ""}`,
        });
        db = yield* observe(name);
        if (!db) {
          return yield* new DatabaseUnavailable({
            database: name,
            message: `MotherDuck database ${name} vanished after create`,
          });
        }
      }

      // Sync snapshot retention against the stored value.
      if (
        news.snapshotRetentionDays !== undefined &&
        news.snapshotRetentionDays !== db.snapshotRetentionDays
      ) {
        const days = Number(news.snapshotRetentionDays);
        yield* Mcp.queryRw({
          sql: `ALTER DATABASE ${quoted} SET SNAPSHOT_RETENTION_DAYS = ${days}`,
        });
        db = { ...db, snapshotRetentionDays: days };
      }

      // Sync schema, last: one request per migration file, in a transaction.
      const queryRw = yield* Mcp.queryRw;
      const context = `query_rw on ${db.name}`;
      const executor = makeStatementExecutor({
        dialect: "duckdb",
        batch: "transaction",
        execute: (sql) =>
          queryRw({ sql, database: name }).pipe(
            Effect.mapError(migrationError(context)),
            Effect.flatMap((result) =>
              result.truncated
                ? Effect.fail(
                    new MigrationError({
                      message: `${context} returned a cut-off result (${result.warning ?? "over 2,000 rows or 50 KB"}); refusing to work from partial rows`,
                    }),
                  )
                : Effect.succeed(rowsOf(result)),
            ),
          ),
      });
      const migrationsInput = migrationsInputOf(news);
      const run = migrationsInput
        ? yield* runMigrations({
            input: migrationsInput,
            stamped: stampedOf(output),
            withExecutor: (apply) => apply(executor),
          })
        : undefined;

      return { ...db, ...migrationsAttrs({ input: migrationsInput, run, output }) };
    }),
    delete: Effect.fn(function* ({ output }) {
      // `IF EXISTS` makes a database that is already gone a no-op.
      const quoted = yield* sqlIdentifier("Database", output.name);
      yield* Mcp.queryRw({ sql: `DROP DATABASE IF EXISTS ${quoted}` });
    }),
  });
