import type {
  GetDatabaseUsageV3Error,
  UsageDatabaseV3Response,
} from "@distilled.cloud/bunny/database";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { Database } from "./Database.ts";

/** The range a usage or statistics read covers. */
export interface DatabaseTimeRange {
  /** Start of the range, as an RFC 3339 time (`2026-12-01T00:00:00Z`). */
  from: string;
  /** End of the range, as an RFC 3339 time. */
  to: string;
}

/**
 * Binding that lets runtime code read one Bunny Database's usage over a time
 * range: rows read, rows written and average latency.
 *
 * The host's scoped API key gets `Database.Statistics` on this database only:
 * it can't read another database's usage, read this database's settings, or
 * mint a token for it. Provide {@link GetUsageHttp} on the host.
 *
 * ### Reading usage at runtime
 * **Example:** Report a database's usage from a Cloudflare Worker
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
 *     const getUsage = yield* Bunny.Database.GetUsage(db);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const usage = yield* getUsage({
 *           from: "2026-12-01T00:00:00Z",
 *           to: "2026-12-31T00:00:00Z",
 *         });
 *         return yield* HttpServerResponse.json({
 *           rowsRead: usage.RowsRead,
 *           rowsWritten: usage.RowsWritten,
 *         });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Database.GetUsageHttp)),
 * ) {}
 * ```
 *
 * @binding
 * @product Bunny Database
 */
export interface GetUsage extends Binding.Service<
  GetUsage,
  "Bunny.Database.GetUsage",
  (
    database: Database,
  ) => Effect.Effect<
    (
      range: DatabaseTimeRange,
    ) => Effect.Effect<UsageDatabaseV3Response, GetDatabaseUsageV3Error, RuntimeContext>
  >
> {}

export const GetUsage = Binding.Service<GetUsage>("Bunny.Database.GetUsage");
