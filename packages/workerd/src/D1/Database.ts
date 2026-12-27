import { migrationsInputOf, type MigrationsInput } from "@alchemy.run/sql/Migrations";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { resolveName } from "../internal/Named.ts";
import type { Providers } from "../Providers.ts";

export interface DatabaseProps {
  /**
   * The database's name. Workers that bind the same name share the
   * database, and a database given another name starts empty.
   * @default a name from the stack, stage and logical id
   */
  name?: string;
  /**
   * SQL migrations to apply on deploy: a directory of `.sql` files (flat,
   * drizzle-kit or Prisma layouts), `{ dir, table?, drizzleTable? }`, or a
   * `Drizzle.Schema`.
   *
   * The pool that serves the database applies them once its nodes are
   * rolled out, through the pool's admin Worker, and keeps their history in
   * the database's `__alchemy_migrations` table. A file that was applied
   * can't be edited or removed.
   *
   * On D1's SQLite, `drizzleTable` names a custom Drizzle journal table to
   * adopt; `drizzleSchema` does not apply to SQLite.
   */
  migrations?: MigrationsInput;
}

export interface Database extends Resource<
  "Workerd.D1.Database",
  DatabaseProps,
  {
    /** The database's name, as every Worker that binds it names it. */
    databaseName: string;
    /** The migrations the database declared, for the pool that serves it. */
    migrations:
      | {
          dir: string;
          table?: string | undefined;
          drizzleSchema?: string | undefined;
          drizzleTable?: string | undefined;
        }
      | undefined;
  },
  never,
  Providers
> {}

/**
 * A D1 database on a workerd pool: a SQLite database Workers query through
 * a binding. workerd keeps a database in one Durable Object, so it
 * replicates to the cluster's bucket as an object does, every query runs
 * on its one copy, and it has the write throughput of one object.
 *
 * A database is a name: workerd creates it on first use, and its data
 * stays with the pool, in the cluster's bucket, when the resource is
 * removed.
 *
 * ### Creating a database
 * **Example:** An application database
 * ```typescript
 * export const App = Workerd.D1.Database("App");
 * ```
 *
 * ### Querying
 * **Example:** Prepared statements through the binding
 * ```typescript
 * export default class Api extends Workerd.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const db = yield* Workerd.D1.QueryDatabase(App);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const row = yield* db.prepare("SELECT count(*) AS n FROM users").first<{ n: number }>();
 *         return HttpServerResponse.text(String(row?.n ?? 0));
 *       }),
 *     };
 *   }).pipe(Effect.provide(Workerd.D1.QueryDatabaseBinding)),
 * ) {}
 * ```
 *
 * **Example:** Effect SQL over the same binding
 * ```typescript
 * const db = yield* Workerd.D1.QueryDatabase(App);
 * const sql = yield* Workerd.D1.SQL(db);
 * const users = yield* sql`SELECT id, name FROM users`;
 * ```
 *
 * ### Migrations
 * **Example:** Applying a directory of SQL files on deploy
 * ```typescript
 * const db = yield* Workerd.D1.QueryDatabase(
 *   yield* Workerd.D1.Database("App", { migrations: "./migrations" }),
 * );
 * ```
 *
 * **Example:** Keeping the history in a table of your own
 * ```typescript
 * const App = Workerd.D1.Database("App", {
 *   migrations: { dir: "./migrations", table: "schema_migrations" },
 * });
 * ```
 *
 * @resource
 * @product D1
 * @category Storage & Databases
 */
export const Database = Resource<Database>("Workerd.D1.Database");

export const DatabaseProvider = () =>
  Provider.succeed(Database, {
    stables: ["databaseName"],
    // A name is the resource's identity: given another, it is another one.
    diff: ({ news, output }) =>
      Effect.sync(() =>
        output !== undefined &&
        isResolved(news) &&
        news.name !== undefined &&
        news.name !== output.databaseName
          ? ({ action: "replace" } as const)
          : undefined,
      ),
    reconcile: ({ id, news, output }) =>
      resolveName({ id, given: news.name, current: output?.databaseName }).pipe(
        Effect.map((databaseName) => {
          const migrations = migrationsInputOf(news);
          return {
            databaseName,
            migrations:
              migrations === undefined
                ? undefined
                : {
                    dir: migrations.dir,
                    table: migrations.table,
                    ...(migrations.drizzleSchema === undefined
                      ? {}
                      : { drizzleSchema: migrations.drizzleSchema }),
                    ...(migrations.drizzleTable === undefined
                      ? {}
                      : { drizzleTable: migrations.drizzleTable }),
                  },
          };
        }),
      ),
    delete: () => Effect.void,
  });
