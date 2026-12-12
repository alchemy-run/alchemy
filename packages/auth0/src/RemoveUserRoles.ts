import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { Role } from "./Role.ts";

/** The runtime client of {@link RemoveUserRoles}. */
export type RemoveUserRolesClient = OperationClient<typeof auth0.deleteUserRoles, "roles">;

/**
 * Remove roles from a user. Remove one or more specified user roles assigned
 * to a user.
 *
 * Bind it to the role; the returned client fills `roles` with the role's ID
 * and takes the rest of the request.
 *
 * The host gets its own Machine to Machine application with the
 * `delete:role_members` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `DELETE /users/{id}/roles`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`DeleteUserRolesRequest`).
 *
 * ### Remove user roles
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const removeUserRoles = yield* Auth0.RemoveUserRoles(MyRole);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* removeUserRoles({ id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.RemoveUserRolesHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface RemoveUserRoles extends Binding.Service<
  RemoveUserRoles,
  "Auth0.RemoveUserRoles",
  (role: Role) => Effect.Effect<RemoveUserRolesClient>
> {}

export const RemoveUserRoles = Binding.Service<RemoveUserRoles>("Auth0.RemoveUserRoles");
