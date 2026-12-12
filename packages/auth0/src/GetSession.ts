import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link GetSession}. */
export type GetSessionClient = OperationClient<typeof auth0.getSession, never>;

/**
 * Get session. Retrieve session information.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `read:sessions` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object.
 *
 * Calls `GET /sessions/{id}`. The request and response are the Management
 * API's, as `@distilled.cloud/auth0` types them (`GetSessionRequest`).
 *
 * ### Get session
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const getSession = yield* Auth0.GetSession();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* getSession({ id: "MJW8Q3U7cQdJqNvK3bTnEmQe1Zm4hJr2" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.GetSessionHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface GetSession extends Binding.Service<
  GetSession,
  "Auth0.GetSession",
  () => Effect.Effect<GetSessionClient>
> {}

export const GetSession = Binding.Service<GetSession>("Auth0.GetSession");
