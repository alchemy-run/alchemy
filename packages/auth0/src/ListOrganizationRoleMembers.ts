import type * as auth0 from "@distilled.cloud/auth0/unstable/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { Organization } from "./Organization.ts";

/** The runtime client of {@link ListOrganizationRoleMembers}. */
export type ListOrganizationRoleMembersClient = OperationClient<
  typeof auth0.getOrganizationRoleMembers,
  "id"
>;

/**
 * List the members assigned to a role in the context of an organization.
 * List the organization members assigned a specific role within the context
 * of an organization.
 *
 * Bind it to the organization; the returned client fills `id` with the
 * organization's ID and takes the rest of the request. The client also has
 * `.pages` and `.items`, which stream every page of the result as it is
 * read.
 *
 * The host gets its own Machine to Machine application with the `read:roles`
 * and `read:organization_members` scopes on the Management API (see
 * `Auth0Bindings`); Auth0 requires both. Auth0 scopes are tenant-wide per
 * object type: the token is not limited to one object.
 *
 * Calls `GET /organizations/{id}/roles/{role_id}/members`. The request and
 * response are the Management API's, as `@distilled.cloud/auth0` types them
 * (`GetOrganizationRoleMembersRequest`). An Early Access operation: the
 * tenant must have the feature enabled.
 *
 * ### List organization role members
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listOrganizationRoleMembers = yield* Auth0.ListOrganizationRoleMembers(MyOrganization);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listOrganizationRoleMembers({ role_id: "rol_0123456789abcdef" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListOrganizationRoleMembersHttp));
 * ```
 *
 * @binding
 * @product Organizations
 */
export interface ListOrganizationRoleMembers extends Binding.Service<
  ListOrganizationRoleMembers,
  "Auth0.ListOrganizationRoleMembers",
  (organization: Organization) => Effect.Effect<ListOrganizationRoleMembersClient>
> {}

export const ListOrganizationRoleMembers = Binding.Service<ListOrganizationRoleMembers>(
  "Auth0.ListOrganizationRoleMembers",
);
