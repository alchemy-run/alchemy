import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link UnlinkUserIdentity}. */
export type UnlinkUserIdentityClient = OperationClient<typeof auth0.deleteUserIdentity, never>;

/**
 * Unlink a User Identity. Unlink a specific secondary account from a target
 * user. This action requires the ID of both the target user and the
 * secondary account.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `update:users` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object. (`update:current_user_identities` is for a user's own token: a
 * client-credentials token with it is refused with 403 "User to be acted on
 * does not match subject in bearer token".)
 *
 * Calls `DELETE /users/{id}/identities/{provider}/{user_id}`. The request
 * and response are the Management API's, as `@distilled.cloud/auth0` types
 * them (`DeleteUserIdentityRequest`).
 *
 * ### Unlink user identity
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const unlinkUserIdentity = yield* Auth0.UnlinkUserIdentity();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* unlinkUserIdentity({
 *         id: "auth0|5f7c8ec7c33c6c004bbafe82",
 *         provider: "auth0",
 *         user_id: "5f7c8ec7c33c6c004bbafe83",
 *       });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.UnlinkUserIdentityHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface UnlinkUserIdentity extends Binding.Service<
  UnlinkUserIdentity,
  "Auth0.UnlinkUserIdentity",
  () => Effect.Effect<UnlinkUserIdentityClient>
> {}

export const UnlinkUserIdentity = Binding.Service<UnlinkUserIdentity>("Auth0.UnlinkUserIdentity");
