import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { Role } from "./Role.ts";

/** The runtime client of {@link AssignUserRoles}. */
export type AssignUserRolesClient = OperationClient<typeof auth0.createUserRole, "roles">;

/**
 * Assign roles to a user. Assign one or more existing user roles to a user.
 * For more information, review [Role-Based Access
 * Control](https://auth0.com/docs/manage-users/access-control/rbac).
 *
 * Bind it to the role; the returned client fills `roles` with the role's ID
 * and takes the rest of the request.
 *
 * The host gets its own Machine to Machine application with the
 * `create:role_members` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `POST /users/{id}/roles`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`CreateUserRoleRequest`).
 *
 * ### Assign user roles
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const assignUserRoles = yield* Auth0.AssignUserRoles(MyRole);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* assignUserRoles({ id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.AssignUserRolesHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface AssignUserRoles extends Binding.Service<
  AssignUserRoles,
  "Auth0.AssignUserRoles",
  (role: Role) => Effect.Effect<AssignUserRolesClient>
> {}

export const AssignUserRoles = Binding.Service<AssignUserRoles>("Auth0.AssignUserRoles");
