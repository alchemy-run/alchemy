import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { Role } from "./Role.ts";

/** The runtime client of {@link RemoveGroupRoles}. */
export type RemoveGroupRolesClient = OperationClient<typeof auth0.deleteGroupRoles, "roles">;

/**
 * Remove roles from a group. Unassign one or more
 * [roles](https://auth0.com/docs/manage-users/access-control/rbac) from a
 * specified group.
 *
 * Bind it to the role; the returned client fills `roles` with the role's ID
 * and takes the rest of the request.
 *
 * The host gets its own Machine to Machine application with the
 * `delete:group_roles` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `DELETE /groups/{id}/roles`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`DeleteGroupRolesRequest`).
 *
 * ### Remove group roles
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const removeGroupRoles = yield* Auth0.RemoveGroupRoles(MyRole);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* removeGroupRoles({ id: "grp_3KbcfsfcwV9XMR8yNBfDFP" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.RemoveGroupRolesHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface RemoveGroupRoles extends Binding.Service<
  RemoveGroupRoles,
  "Auth0.RemoveGroupRoles",
  (role: Role) => Effect.Effect<RemoveGroupRolesClient>
> {}

export const RemoveGroupRoles = Binding.Service<RemoveGroupRoles>("Auth0.RemoveGroupRoles");
