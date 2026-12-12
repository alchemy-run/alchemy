import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { Role } from "./Role.ts";

/** The runtime client of {@link AssignGroupRoles}. */
export type AssignGroupRolesClient = OperationClient<typeof auth0.createGroupRole, "roles">;

/**
 * Assign roles to a group. Assign one or more
 * [roles](https://auth0.com/docs/manage-users/access-control/rbac) to a
 * specified group.
 *
 * Bind it to the role; the returned client fills `roles` with the role's ID
 * and takes the rest of the request.
 *
 * The host gets its own Machine to Machine application with the
 * `create:group_roles` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `POST /groups/{id}/roles`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`CreateGroupRoleRequest`).
 *
 * ### Assign group roles
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const assignGroupRoles = yield* Auth0.AssignGroupRoles(MyRole);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* assignGroupRoles({ id: "grp_3KbcfsfcwV9XMR8yNBfDFP" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.AssignGroupRolesHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface AssignGroupRoles extends Binding.Service<
  AssignGroupRoles,
  "Auth0.AssignGroupRoles",
  (role: Role) => Effect.Effect<AssignGroupRolesClient>
> {}

export const AssignGroupRoles = Binding.Service<AssignGroupRoles>("Auth0.AssignGroupRoles");
