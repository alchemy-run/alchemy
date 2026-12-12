import type * as auth0 from "@distilled.cloud/auth0/unstable/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { Organization } from "./Organization.ts";

/** The runtime client of {@link ListOrganizationRoleGroups}. */
export type ListOrganizationRoleGroupsClient = OperationClient<
  typeof auth0.getOrganizationRoleGroups,
  "organization_id"
>;

/**
 * List the groups assigned to a role in the context of an organization.
 * Retrieve the list of groups assigned to a role in the context of an
 * organization.
 *
 * Bind it to the organization; the returned client fills `organization_id`
 * with the organization's ID and takes the rest of the request. The client
 * also has `.pages` and `.items`, which stream every page of the result as
 * it is read.
 *
 * The host gets its own Machine to Machine application with the `read:roles`
 * and `read:organization_groups` scopes on the Management API (see
 * `Auth0Bindings`); Auth0 requires both. Auth0 scopes are tenant-wide per
 * object type: the token is not limited to one object.
 *
 * Calls `GET /organizations/{organization_id}/roles/{role_id}/groups`. The
 * request and response are the Management API's, as `@distilled.cloud/auth0`
 * types them (`GetOrganizationRoleGroupsRequest`). An Early Access
 * operation: the tenant must have the feature enabled.
 *
 * ### List organization role groups
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listOrganizationRoleGroups = yield* Auth0.ListOrganizationRoleGroups(MyOrganization);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listOrganizationRoleGroups({ role_id: "rol_0123456789abcdef" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListOrganizationRoleGroupsHttp));
 * ```
 *
 * @binding
 * @product Organizations
 */
export interface ListOrganizationRoleGroups extends Binding.Service<
  ListOrganizationRoleGroups,
  "Auth0.ListOrganizationRoleGroups",
  (organization: Organization) => Effect.Effect<ListOrganizationRoleGroupsClient>
> {}

export const ListOrganizationRoleGroups = Binding.Service<ListOrganizationRoleGroups>(
  "Auth0.ListOrganizationRoleGroups",
);
