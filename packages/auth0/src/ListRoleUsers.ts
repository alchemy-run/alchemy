import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { Role } from "./Role.ts";

/** The runtime client of {@link ListRoleUsers}. */
export type ListRoleUsersClient = OperationClient<typeof auth0.getRoleUser, "id">;

/**
 * Get a role's users. Retrieve list of users associated with a specific
 * role. For Dashboard instructions, review [View Users Assigned to
 * Roles](https://auth0.com/docs/manage-users/access-control/configure-core-rbac/roles/view-users-assigned-to-roles).
 *
 * Bind it to the role; the returned client fills `id` with the role's ID and
 * takes the rest of the request. The client also has `.pages` and `.items`,
 * which stream every page of the result as it is read.
 *
 * The host gets its own Machine to Machine application with the
 * `read:role_members` scope on the Management API (see `Auth0Bindings`);
 * Auth0 also accepts `read:users` and `read:roles` together. Auth0 scopes
 * are tenant-wide per object type: the token is not limited to one object.
 *
 * Calls `GET /roles/{id}/users`. The request and response are the Management
 * API's, as `@distilled.cloud/auth0` types them (`GetRoleUserRequest`).
 *
 * ### List role users
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listRoleUsers = yield* Auth0.ListRoleUsers(MyRole);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listRoleUsers();
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListRoleUsersHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ListRoleUsers extends Binding.Service<
  ListRoleUsers,
  "Auth0.ListRoleUsers",
  (role: Role) => Effect.Effect<ListRoleUsersClient>
> {}

export const ListRoleUsers = Binding.Service<ListRoleUsers>("Auth0.ListRoleUsers");
