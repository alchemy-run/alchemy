import type { ConfigError } from "@distilled.cloud/core/errors";
import * as Mcp from "@distilled.cloud/motherduck/mcp";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { AccessToken } from "./AccessToken.ts";
import type { Database } from "./Database.ts";
import { rowsOf } from "./internal/Sql.ts";
import * as MotherDuckBindings from "./MotherDuckBindings.ts";

/**
 * What a query returns: `columns`, `columnTypes` and `rows`, one array per
 * row in column order. BIGINT, HUGEINT and DECIMAL values arrive as
 * strings. `truncated` is true when rows were dropped. MotherDuck marks
 * every member optional; {@link queryRows} reads the rows either way.
 */
export type QueryResult = Mcp.QueryResponse;

/** A query result's rows as objects keyed by column name. */
export const queryRows: (result: QueryResult) => Array<Record<string, unknown>> = rowsOf;

export interface QueryClient {
  /**
   * Run one read-only SQL statement in the bound database. A statement
   * that writes fails with `QueryNotReadOnly`, SQL DuckDB rejects with
   * `QueryFailed`, and one that runs past 55 seconds with `QueryTimedOut`.
   * `ConfigError` means the host holds no token.
   */
  query(sql: string): Effect.Effect<QueryResult, Mcp.QueryError | ConfigError, RuntimeContext>;
}

/**
 * Run read-only SQL against a MotherDuck {@link Database} from a Worker,
 * Lambda, or any other host. Queries go over HTTPS to MotherDuck's remote
 * MCP server, so the host needs no DuckDB client.
 *
 * MotherDuck issues no workload identity, so the host signs in with the
 * {@link AccessToken} you pass. It is stored on the host as a secret. The
 * token's account must own the database: an account sees only its own
 * databases, so declare the database in a stack deployed with that
 * account's token (`MOTHERDUCK_TOKEN`). MotherDuck itself refuses writes
 * through this binding, whatever the token's type.
 *
 * ### Limits
 * MotherDuck stops a query after 55 seconds and returns at most 2,000 rows
 * and 50 KB per result; `truncated` says when rows were dropped. The server
 * takes one SQL string with no parameters, so quote any value you put in it.
 *
 * A `read_scaling` token reads a replica that trails the database by up to
 * about a minute. A writer publishes its changes within seconds with
 * `CREATE SNAPSHOT OF <database>`.
 *
 * ### Querying a Database
 * **Example:** Read rows in a Cloudflare Worker
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // init
 *     const db = yield* MotherDuck.Query(Warehouse, ReaderToken);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         // runtime
 *         const result = yield* db.query("SELECT id, email FROM users LIMIT 10");
 *         return yield* HttpServerResponse.json(MotherDuck.queryRows(result));
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(MotherDuck.QueryHttp)),
 * ) {}
 * ```
 *
 * **Example:** The database and a read-scaling token for it
 * ```typescript
 * // Deployed as the service account that owns the database.
 * export const Warehouse = MotherDuck.Database("Warehouse", {
 *   migrations: "./migrations",
 * });
 * export const ReaderToken = MotherDuck.AccessToken("ReaderToken", {
 *   serviceAccount: "reporting",
 *   tokenType: "read_scaling",
 * });
 * ```
 *
 * **Example:** Handle a SQL error
 * ```typescript
 * const rows = yield* db.query("SELECT * FROM missing").pipe(
 *   Effect.map(MotherDuck.queryRows),
 *   Effect.catchTag("QueryFailed", (error) => Effect.succeed([{ error: error.message }])),
 * );
 * ```
 *
 * @binding
 * @product Database
 */
export interface Query extends Binding.Service<
  Query,
  "MotherDuck.Query",
  (database: Database, token: AccessToken) => Effect.Effect<QueryClient>
> {}

export const Query = Binding.Service<Query>("MotherDuck.Query");

/**
 * Implementation of {@link Query} over MotherDuck's remote MCP server
 * (`query`), usable from any host.
 *
 * @layer
 * @provides MotherDuck.Query
 * @product Database
 */
export const QueryHttp = Layer.effect(
  Query,
  Effect.sync(() =>
    Effect.fn(function* (database: Database, token: AccessToken) {
      const name = yield* database.name;
      const authorize = yield* MotherDuckBindings.withToken(token);
      return {
        query: (sql) => Effect.flatMap(name, (database) => authorize(Mcp.query({ database, sql }))),
      } satisfies QueryClient;
    }),
  ),
);
