import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link RevokeSession}. */
export type RevokeSessionClient = OperationClient<typeof auth0.revokeSession, never>;

/**
 * Revokes a session. Revokes a session by ID and all associated refresh
 * tokens.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `delete:sessions` and `delete:refresh_tokens` scopes on the Management API
 * (see `Auth0Bindings`): revoking a session also revokes its refresh tokens,
 * and Auth0 refuses the call with either scope alone. Auth0 scopes are
 * tenant-wide per object type: the token is not limited to one object.
 *
 * Calls `POST /sessions/{id}/revoke`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`RevokeSessionRequest`).
 *
 * ### Revoke session
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const revokeSession = yield* Auth0.RevokeSession();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* revokeSession({ id: "MJW8Q3U7cQdJqNvK3bTnEmQe1Zm4hJr2" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.RevokeSessionHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface RevokeSession extends Binding.Service<
  RevokeSession,
  "Auth0.RevokeSession",
  () => Effect.Effect<RevokeSessionClient>
> {}

export const RevokeSession = Binding.Service<RevokeSession>("Auth0.RevokeSession");
