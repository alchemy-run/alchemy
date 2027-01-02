import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link DeleteUserSessions}. */
export type DeleteUserSessionsClient = OperationClient<typeof auth0.deleteSessionsForUser, never>;

/**
 * Delete sessions for user. Delete all sessions for a user.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `delete:sessions` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object.
 *
 * Calls `DELETE /users/{user_id}/sessions`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`DeleteSessionsForUserRequest`).
 *
 * ### Delete user sessions
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const deleteUserSessions = yield* Auth0.DeleteUserSessions();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* deleteUserSessions({ user_id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.DeleteUserSessionsHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface DeleteUserSessions extends Binding.Service<
  DeleteUserSessions,
  "Auth0.DeleteUserSessions",
  () => Effect.Effect<DeleteUserSessionsClient>
> {}

export const DeleteUserSessions = Binding.Service<DeleteUserSessions>("Auth0.DeleteUserSessions");
