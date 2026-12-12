import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { Organization } from "./Organization.ts";

/** The runtime client of {@link RemoveOrganizationMemberRoles}. */
export type RemoveOrganizationMemberRolesClient = OperationClient<
  typeof auth0.deleteOrganizationMemberRoles,
  "id"
>;

/**
 * Delete user roles from an Organization member. Remove one or more
 * Organization-specific
 * [roles](https://auth0.com/docs/manage-users/access-control/rbac) from a
 * given user.
 *
 * Bind it to the organization; the returned client fills `id` with the
 * organization's ID and takes the rest of the request.
 *
 * The host gets its own Machine to Machine application with the
 * `delete:organization_member_roles` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `DELETE /organizations/{id}/members/{user_id}/roles`. The request
 * and response are the Management API's, as `@distilled.cloud/auth0` types
 * them (`DeleteOrganizationMemberRolesRequest`).
 *
 * ### Remove organization member roles
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const removeOrganizationMemberRoles = yield* Auth0.RemoveOrganizationMemberRoles(MyOrganization);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* removeOrganizationMemberRoles({ user_id: "auth0|5f7c8ec7c33c6c004bbafe82", roles: ["rol_0123456789abcdef"] });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.RemoveOrganizationMemberRolesHttp));
 * ```
 *
 * @binding
 * @product Organizations
 */
export interface RemoveOrganizationMemberRoles extends Binding.Service<
  RemoveOrganizationMemberRoles,
  "Auth0.RemoveOrganizationMemberRoles",
  (organization: Organization) => Effect.Effect<RemoveOrganizationMemberRolesClient>
> {}

export const RemoveOrganizationMemberRoles = Binding.Service<RemoveOrganizationMemberRoles>(
  "Auth0.RemoveOrganizationMemberRoles",
);
