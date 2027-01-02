import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link DeleteUser}. */
export type DeleteUserClient = OperationClient<typeof auth0.deleteUser, never>;

/**
 * Delete a User. Delete a user by user ID. This action cannot be undone. For
 * Auth0 Dashboard instructions, see [Delete
 * Users](https://auth0.com/docs/manage-users/user-accounts/delete-users).
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `delete:users` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object.
 *
 * Calls `DELETE /users/{id}`. The request and response are the Management
 * API's, as `@distilled.cloud/auth0` types them (`DeleteUserRequest`).
 *
 * ### Delete user
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const deleteUser = yield* Auth0.DeleteUser();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* deleteUser({ id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.DeleteUserHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface DeleteUser extends Binding.Service<
  DeleteUser,
  "Auth0.DeleteUser",
  () => Effect.Effect<DeleteUserClient>
> {}

export const DeleteUser = Binding.Service<DeleteUser>("Auth0.DeleteUser");
