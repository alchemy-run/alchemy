import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import type { Database } from "./Database.ts";
import type { TokenAuthorization } from "./DatabaseToken.ts";

/**
 * libSQL connection accessors for one Bunny Database. Resolving them does
 * not open a connection; pass the client to `SQL.LibSQL` or
 * `Drizzle.LibSQL`, or read `url` / `authToken` for `@libsql/client`.
 */
export interface ConnectClient {
  /** libSQL URL of the database (`libsql://<hostname>`). */
  url: Effect.Effect<string, never, RuntimeContext>;
  /** Access token for the database. */
  authToken: Effect.Effect<Redacted.Redacted<string>, never, RuntimeContext>;
}

export interface ConnectOptions {
  /**
   * Access level of the token minted for this host. A `read-only` token is
   * refused by the database on any write.
   * @default "full-access"
   */
  authorization?: TokenAuthorization;
}

/**
 * Connect to a Bunny Database from a Worker, Function, Edge Script or other
 * host. The host gets the database's URL and its own {@link DatabaseToken} as
 * a secret. Your bunny.net API key stays on your machine.
 *
 * The token is minted on the first deploy and kept in state: a redeploy binds
 * the same token. It never expires, so a host keeps working between deploys;
 * it ends when the database is deleted. bunny.net can't cancel one token, so
 * destroying the host alone leaves its token valid: revoke every token of the
 * database (see {@link DatabaseToken}) if that host's secret may have leaked.
 *
 * Bunny Database speaks libSQL, so the client has the shape `Turso.Connect`
 * returns and works with the same libraries. Use the HTTP build of
 * `@libsql/client` (`@libsql/client/web`) on a Worker.
 *
 * ### Querying a database
 * **Example:** Effect SQL from a Cloudflare Worker
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as SQL from "@alchemy.run/sql/SQLite";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Db = Bunny.Database.Database("Db", { migrations: "./migrations" });
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const db = yield* Db;
 *     const conn = yield* Bunny.Database.Connect(db);
 *     const sql = yield* SQL.LibSQL(conn);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const users = yield* sql`SELECT id, name FROM users`;
 *         return yield* HttpServerResponse.json(users);
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Database.ConnectHttp)),
 * ) {}
 * ```
 *
 * **Example:** Drizzle over a Bunny Database
 * ```typescript
 * import * as Drizzle from "@alchemy.run/drizzle/LibSQL";
 *
 * const conn = yield* Bunny.Database.Connect(db);
 * const drizzle = yield* Drizzle.LibSQL(conn);
 * ```
 *
 * **Example:** `@libsql/client` directly
 * ```typescript
 * import { createClient } from "@libsql/client/web";
 * import * as Redacted from "effect/Redacted";
 *
 * const conn = yield* Bunny.Database.Connect(db);
 * // inside a handler
 * const url = yield* conn.url;
 * const authToken = yield* conn.authToken;
 * const client = createClient({ url, authToken: Redacted.value(authToken) });
 * ```
 *
 * ### Read-only access
 * **Example:** A host that can only read
 * ```typescript
 * const conn = yield* Bunny.Database.Connect(db, { authorization: "read-only" });
 * ```
 *
 * @binding
 * @product Bunny Database
 */
export interface Connect extends Binding.Service<
  Connect,
  "Bunny.Database.Connect",
  (database: Database, options?: ConnectOptions) => Effect.Effect<ConnectClient>
> {}

export const Connect = Binding.Service<Connect>("Bunny.Database.Connect");
