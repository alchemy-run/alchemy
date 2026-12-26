import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { Organization } from "./Organization.ts";

/** The runtime client of {@link RemoveOrganizationGroupRoles}. */
export type RemoveOrganizationGroupRolesClient = OperationClient<
  typeof auth0.deleteOrganizationGroupRoles,
  "organization_id"
>;

/**
 * Remove roles assigned to a group in an organization context. Unassign one
 * or more roles from a specified group in the context of an organization.
 *
 * Bind it to the organization; the returned client fills `organization_id`
 * with the organization's ID and takes the rest of the request.
 *
 * The host gets its own Machine to Machine application with the
 * `delete:organization_group_roles` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `DELETE /organizations/{organization_id}/groups/{group_id}/roles`.
 * The request and response are the Management API's, as
 * `@distilled.cloud/auth0` types them
 * (`DeleteOrganizationGroupRolesRequest`).
 *
 * ### Remove organization group roles
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const removeOrganizationGroupRoles = yield* Auth0.RemoveOrganizationGroupRoles(MyOrganization);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* removeOrganizationGroupRoles({ group_id: "grp_3KbcfsfcwV9XMR8yNBfDFP", roles: ["rol_0123456789abcdef"] });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.RemoveOrganizationGroupRolesHttp));
 * ```
 *
 * @binding
 * @product Organizations
 */
export interface RemoveOrganizationGroupRoles extends Binding.Service<
  RemoveOrganizationGroupRoles,
  "Auth0.RemoveOrganizationGroupRoles",
  (organization: Organization) => Effect.Effect<RemoveOrganizationGroupRolesClient>
> {}

export const RemoveOrganizationGroupRoles = Binding.Service<RemoveOrganizationGroupRoles>(
  "Auth0.RemoveOrganizationGroupRoles",
);
