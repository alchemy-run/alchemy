import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link GetDailyStats}. */
export type GetDailyStatsClient = OperationClient<typeof auth0.getDaily, never>;

/**
 * Get daily stats. Retrieve the number of logins, signups and
 * breached-password detections (subscription required) that occurred each
 * day within a specified date range.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the `read:stats`
 * scope on the Management API (see `Auth0Bindings`). Auth0 scopes are
 * tenant-wide per object type: the token is not limited to one object.
 *
 * Calls `GET /stats/daily`. The request and response are the Management
 * API's, as `@distilled.cloud/auth0` types them (`GetDailyRequest`).
 *
 * ### Get daily stats
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const getDailyStats = yield* Auth0.GetDailyStats();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* getDailyStats();
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.GetDailyStatsHttp));
 * ```
 *
 * @binding
 * @product Monitoring
 */
export interface GetDailyStats extends Binding.Service<
  GetDailyStats,
  "Auth0.GetDailyStats",
  () => Effect.Effect<GetDailyStatsClient>
> {}

export const GetDailyStats = Binding.Service<GetDailyStats>("Auth0.GetDailyStats");
