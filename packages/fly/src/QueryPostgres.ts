import type { GatewayTimeout } from "@distilled.cloud/fly-io";
import type * as machines from "@distilled.cloud/fly-io/machines";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { Postgres } from "./Postgres.ts";

export interface QueryPostgresOptions {
  /**
   * Database to run the read-only SQL against.
   *
   * @default "fly-db"
   */
  database?: string;
}

export type QueryPostgresError = machines.PostgresDatabasesQueryError | GatewayTimeout;

export type QueryPostgresClient = (
  sql: string,
  options?: QueryPostgresOptions,
) => Effect.Effect<machines.PostgresQueryResponse, QueryPostgresError, RuntimeContext>;

/**
 * Bind a {@link Postgres} cluster to run read-only SQL over Fly's HTTPS
 * `/v1/postgres/{id}/databases/{database}/query` endpoint — no 6PN or
 * WireGuard route required.
 *
 * SQL runs inside a read-only transaction as `pg_read_all_data` with a
 * statement timeout and a 1,000-row result cap. Write or DDL statements fail
 * with `UnprocessableEntity`. Provide {@link QueryPostgresHttp}.
 *
 * {@link QueryPostgresHttp} binds the deployment's `FLY_API_TOKEN` as a scoped
 * App secret on the host Service because Fly's HTTPS query endpoint requires a
 * Fly API token. Prefer {@link ConnectPostgres} when the Service already has a
 * 6PN route and should only hold cluster database credentials.
 *
 * ### Run a read-only query
 * **Example:** Query from a Service
 * ```typescript
 * import * as Fly from "@alchemy.run/fly";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * const Db = Fly.Postgres("Db", { region: "iad", plan: "dev-256" });
 *
 * export default class Api extends Fly.Service<Api>()(
 *   "Api",
 *   { main: import.meta.url, port: 3000 },
 *   Effect.gen(function* () {
 *     const query = yield* Fly.QueryPostgres(Db);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const result = yield* query("SELECT 1 AS ok");
 *         return yield* HttpServerResponse.json({ rows: result.rows });
 *       }),
 *     };
 *   }).pipe(Effect.provide(Fly.QueryPostgresHttp)),
 * ) {}
 * ```
 *
 * **Example:** Query a specific database
 * ```typescript
 * import * as Fly from "@alchemy.run/fly";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * const Db = Fly.Postgres("Db", { region: "iad", plan: "dev-256" });
 *
 * export default class Reports extends Fly.Service<Reports>()(
 *   "Reports",
 *   { main: import.meta.url, port: 3000 },
 *   Effect.gen(function* () {
 *     const query = yield* Fly.QueryPostgres(Db);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const result = yield* query("SELECT count(*) FROM events", {
 *           database: "analytics",
 *         });
 *         return yield* HttpServerResponse.json({ rows: result.rows });
 *       }),
 *     };
 *   }).pipe(Effect.provide(Fly.QueryPostgresHttp)),
 * ) {}
 * ```
 *
 * @binding
 * @product Postgres
 */
export interface QueryPostgres extends Binding.Service<
  QueryPostgres,
  "Fly.QueryPostgres",
  (postgres: Postgres) => Effect.Effect<QueryPostgresClient>
> {}

export const QueryPostgres = Binding.Service<QueryPostgres>("Fly.QueryPostgres");
