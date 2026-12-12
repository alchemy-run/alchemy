import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link RevokeUserAccess}. */
export type RevokeUserAccessClient = OperationClient<typeof auth0.revokeUserAccess, never>;

/**
 * Revokes selected resources from a user. Revokes selected resources related
 * to a user (sessions, refresh tokens, ...).
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `delete:sessions` and `delete:refresh_tokens` scopes on the Management API
 * (see `Auth0Bindings`): Auth0 refuses the call with either one alone. Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object.
 *
 * Calls `POST /users/{id}/revoke-access`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`RevokeUserAccessRequest`).
 *
 * ### Revoke user access
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const revokeUserAccess = yield* Auth0.RevokeUserAccess();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* revokeUserAccess({ id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.RevokeUserAccessHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface RevokeUserAccess extends Binding.Service<
  RevokeUserAccess,
  "Auth0.RevokeUserAccess",
  () => Effect.Effect<RevokeUserAccessClient>
> {}

export const RevokeUserAccess = Binding.Service<RevokeUserAccess>("Auth0.RevokeUserAccess");
