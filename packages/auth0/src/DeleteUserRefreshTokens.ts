import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link DeleteUserRefreshTokens}. */
export type DeleteUserRefreshTokensClient = OperationClient<
  typeof auth0.deleteRefreshTokensForUser,
  never
>;

/**
 * Delete refresh tokens for a user. Delete all refresh tokens for a user.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `delete:refresh_tokens` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `DELETE /users/{user_id}/refresh-tokens`. The request and response
 * are the Management API's, as `@distilled.cloud/auth0` types them
 * (`DeleteRefreshTokensForUserRequest`).
 *
 * ### Delete user refresh tokens
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const deleteUserRefreshTokens = yield* Auth0.DeleteUserRefreshTokens();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* deleteUserRefreshTokens({ user_id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.DeleteUserRefreshTokensHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface DeleteUserRefreshTokens extends Binding.Service<
  DeleteUserRefreshTokens,
  "Auth0.DeleteUserRefreshTokens",
  () => Effect.Effect<DeleteUserRefreshTokensClient>
> {}

export const DeleteUserRefreshTokens = Binding.Service<DeleteUserRefreshTokens>(
  "Auth0.DeleteUserRefreshTokens",
);
