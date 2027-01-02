import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link GetLog}. */
export type GetLogClient = OperationClient<typeof auth0.getLog, never>;

/**
 * Get a log event by id. Retrieve an individual log event.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the `read:logs`
 * scope on the Management API (see `Auth0Bindings`). Auth0 scopes are
 * tenant-wide per object type: the token is not limited to one object.
 *
 * Calls `GET /logs/{id}`. The request and response are the Management API's,
 * as `@distilled.cloud/auth0` types them (`GetLogRequest`).
 *
 * ### Get log
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const getLog = yield* Auth0.GetLog();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* getLog({ id: "90020241211123456789012345678901234567890123456789" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.GetLogHttp));
 * ```
 *
 * @binding
 * @product Monitoring
 */
export interface GetLog extends Binding.Service<
  GetLog,
  "Auth0.GetLog",
  () => Effect.Effect<GetLogClient>
> {}

export const GetLog = Binding.Service<GetLog>("Auth0.GetLog");
