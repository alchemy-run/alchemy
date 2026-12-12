import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { Organization } from "./Organization.ts";

/** The runtime client of {@link AssignOrganizationMemberRoles}. */
export type AssignOrganizationMemberRolesClient = OperationClient<
  typeof auth0.createOrganizationMemberRole,
  "id"
>;

/**
 * Assign user roles to an Organization member. Assign one or more
 * [roles](https://auth0.com/docs/manage-users/access-control/rbac) to a user
 * to determine their access for a specific Organization.
 *
 * Bind it to the organization; the returned client fills `id` with the
 * organization's ID and takes the rest of the request.
 *
 * The host gets its own Machine to Machine application with the
 * `create:organization_member_roles` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `POST /organizations/{id}/members/{user_id}/roles`. The request and
 * response are the Management API's, as `@distilled.cloud/auth0` types them
 * (`CreateOrganizationMemberRoleRequest`).
 *
 * ### Assign organization member roles
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const assignOrganizationMemberRoles = yield* Auth0.AssignOrganizationMemberRoles(MyOrganization);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* assignOrganizationMemberRoles({ user_id: "auth0|5f7c8ec7c33c6c004bbafe82", roles: ["rol_0123456789abcdef"] });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.AssignOrganizationMemberRolesHttp));
 * ```
 *
 * @binding
 * @product Organizations
 */
export interface AssignOrganizationMemberRoles extends Binding.Service<
  AssignOrganizationMemberRoles,
  "Auth0.AssignOrganizationMemberRoles",
  (organization: Organization) => Effect.Effect<AssignOrganizationMemberRolesClient>
> {}

export const AssignOrganizationMemberRoles = Binding.Service<AssignOrganizationMemberRoles>(
  "Auth0.AssignOrganizationMemberRoles",
);
