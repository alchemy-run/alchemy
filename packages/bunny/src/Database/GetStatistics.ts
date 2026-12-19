import type {
  GetDatabaseStatisticsV3Error,
  StatsDatabaseV3Response,
} from "@distilled.cloud/bunny/database";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { Database } from "./Database.ts";
import type { DatabaseTimeRange } from "./GetUsage.ts";

/**
 * Binding that lets runtime code read one Bunny Database's hourly charts
 * over a time range: rows read and written, queries served, storage used and
 * latency by percentile. Each chart is a list of `[time, value]` pairs, one
 * per hour.
 *
 * The host's scoped API key gets `Database.Statistics` on this database only.
 * Provide {@link GetStatisticsHttp} on the host.
 *
 * ### Reading statistics at runtime
 * **Example:** Chart a day of queries from a Cloudflare Worker
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Db = Bunny.Database.Database("Db", {});
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const db = yield* Db;
 *     const getStatistics = yield* Bunny.Database.GetStatistics(db);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const stats = yield* getStatistics({
 *           from: "2026-12-18T00:00:00Z",
 *           to: "2026-12-19T00:00:00Z",
 *         });
 *         return yield* HttpServerResponse.json({
 *           queries: stats.QueryCount.Data,
 *           p99: stats.Latency.Data.p99?.Data,
 *         });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Database.GetStatisticsHttp)),
 * ) {}
 * ```
 *
 * @binding
 * @product Bunny Database
 */
export interface GetStatistics extends Binding.Service<
  GetStatistics,
  "Bunny.Database.GetStatistics",
  (
    database: Database,
  ) => Effect.Effect<
    (
      range: DatabaseTimeRange,
    ) => Effect.Effect<StatsDatabaseV3Response, GetDatabaseStatisticsV3Error, RuntimeContext>
  >
> {}

export const GetStatistics = Binding.Service<GetStatistics>("Bunny.Database.GetStatistics");
