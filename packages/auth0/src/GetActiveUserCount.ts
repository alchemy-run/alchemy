import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link GetActiveUserCount}. */
export type GetActiveUserCountClient = OperationClient<typeof auth0.getActiveUsers, never>;

/**
 * Get active users count. Retrieve the number of active users that logged in
 * during the last 30 days.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the `read:stats`
 * scope on the Management API (see `Auth0Bindings`). Auth0 scopes are
 * tenant-wide per object type: the token is not limited to one object.
 *
 * Calls `GET /stats/active-users`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`GetActiveUsersRequest`).
 *
 * ### Get active user count
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const getActiveUserCount = yield* Auth0.GetActiveUserCount();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* getActiveUserCount();
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.GetActiveUserCountHttp));
 * ```
 *
 * @binding
 * @product Monitoring
 */
export interface GetActiveUserCount extends Binding.Service<
  GetActiveUserCount,
  "Auth0.GetActiveUserCount",
  () => Effect.Effect<GetActiveUserCountClient>
> {}

export const GetActiveUserCount = Binding.Service<GetActiveUserCount>("Auth0.GetActiveUserCount");
