import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { Role } from "./Role.ts";

/** The runtime client of {@link AssignRoleUsers}. */
export type AssignRoleUsersClient = OperationClient<typeof auth0.createRoleUser, "id">;

/**
 * Assign users to a role. Assign one or more users to an existing user role.
 * To learn more, review [Role-Based Access
 * Control](https://auth0.com/docs/manage-users/access-control/rbac).
 *
 * Bind it to the role; the returned client fills `id` with the role's ID and
 * takes the rest of the request.
 *
 * The host gets its own Machine to Machine application with the
 * `create:role_members` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `POST /roles/{id}/users`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`CreateRoleUserRequest`).
 *
 * ### Assign role users
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const assignRoleUsers = yield* Auth0.AssignRoleUsers(MyRole);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* assignRoleUsers({ users: ["auth0|5f7c8ec7c33c6c004bbafe82"] });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.AssignRoleUsersHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface AssignRoleUsers extends Binding.Service<
  AssignRoleUsers,
  "Auth0.AssignRoleUsers",
  (role: Role) => Effect.Effect<AssignRoleUsersClient>
> {}

export const AssignRoleUsers = Binding.Service<AssignRoleUsers>("Auth0.AssignRoleUsers");
