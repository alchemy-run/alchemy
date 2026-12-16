import type { ConfigError } from "@distilled.cloud/core/errors";
import * as Mcp from "@distilled.cloud/motherduck/mcp";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { AccessToken } from "./AccessToken.ts";
import type { Database } from "./Database.ts";
import * as MotherDuckBindings from "./MotherDuckBindings.ts";
import type { QueryClient, QueryResult } from "./Query.ts";

export interface QueryReadWriteClient extends QueryClient {
  /**
   * Run SQL that may write in the bound database. Several `;`-separated
   * statements run in order and the last one's rows come back. SQL DuckDB
   * rejects fails with `QueryFailed`, and a request that runs past 55
   * seconds with `QueryTimedOut`. `ConfigError` means the host holds no
   * token.
   */
  execute(sql: string): Effect.Effect<QueryResult, Mcp.QueryRwError | ConfigError, RuntimeContext>;
}

/**
 * Read and write a MotherDuck {@link Database} from a Worker, Lambda, or
 * any other host: `query` for read-only SQL, `execute` for SQL that may
 * write. Both go over HTTPS to MotherDuck's remote MCP server.
 *
 * MotherDuck issues no workload identity, so the host signs in with the
 * {@link AccessToken} you pass, a `read_write` one. It is stored on the
 * host as a secret. The token's account must own the database: an account
 * sees only its own databases, so declare the database in a stack deployed
 * with that account's token (`MOTHERDUCK_TOKEN`).
 *
 * The token runs any SQL as its account, not only in this database: the
 * client sets the database a statement runs in, and MotherDuck has no
 * narrower grant. Give the host a service account that owns nothing else.
 *
 * ### Limits
 * MotherDuck stops a request after 55 seconds and returns at most 2,000
 * rows and 50 KB per result; `truncated` says when rows were dropped. The
 * server takes one SQL string with no parameters, so quote any value you
 * put in it.
 *
 * ### Writing to a Database
 * **Example:** Insert and read back in a Cloudflare Worker
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // init
 *     const db = yield* MotherDuck.QueryReadWrite(Warehouse, WriterToken);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         // runtime
 *         yield* db.execute("INSERT INTO visits VALUES (now())");
 *         const result = yield* db.query("SELECT count(*) AS visits FROM visits");
 *         return yield* HttpServerResponse.json(MotherDuck.queryRows(result));
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(MotherDuck.QueryReadWriteHttp)),
 * ) {}
 * ```
 *
 * **Example:** The database and a read-write token for it
 * ```typescript
 * // Deployed as the service account that owns the database.
 * export const Warehouse = MotherDuck.Database("Warehouse", {
 *   migrations: "./migrations",
 * });
 * export const WriterToken = MotherDuck.AccessToken("WriterToken", {
 *   serviceAccount: "ingest",
 * });
 * ```
 *
 * **Example:** Several statements in one transaction
 * ```typescript
 * yield* db.execute(
 *   "BEGIN; UPDATE stock SET n = n - 1 WHERE sku = 'a1'; INSERT INTO orders VALUES ('a1'); COMMIT",
 * );
 * ```
 *
 * @binding
 * @product Database
 */
export interface QueryReadWrite extends Binding.Service<
  QueryReadWrite,
  "MotherDuck.QueryReadWrite",
  (database: Database, token: AccessToken) => Effect.Effect<QueryReadWriteClient>
> {}

export const QueryReadWrite = Binding.Service<QueryReadWrite>("MotherDuck.QueryReadWrite");

/**
 * Implementation of {@link QueryReadWrite} over MotherDuck's remote MCP
 * server (`query` and `query_rw`), usable from any host.
 *
 * @layer
 * @provides MotherDuck.QueryReadWrite
 * @product Database
 */
export const QueryReadWriteHttp = Layer.effect(
  QueryReadWrite,
  Effect.sync(() =>
    Effect.fn(function* (database: Database, token: AccessToken) {
      const name = yield* database.name;
      const authorize = yield* MotherDuckBindings.withToken(token);
      return {
        query: (sql) => Effect.flatMap(name, (database) => authorize(Mcp.query({ database, sql }))),
        execute: (sql) =>
          Effect.flatMap(name, (database) => authorize(Mcp.queryRw({ database, sql }))),
      } satisfies QueryReadWriteClient;
    }),
  ),
);
