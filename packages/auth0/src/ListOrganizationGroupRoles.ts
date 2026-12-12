import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { Organization } from "./Organization.ts";

/** The runtime client of {@link ListOrganizationGroupRoles}. */
export type ListOrganizationGroupRolesClient = OperationClient<
  typeof auth0.getOrganizationGroupRoles,
  "organization_id"
>;

/**
 * List the roles assigned to a group in the context of an organization.
 * Lists the roles assigned to the specified group in the context of an
 * organization.
 *
 * Bind it to the organization; the returned client fills `organization_id`
 * with the organization's ID and takes the rest of the request. The client
 * also has `.pages` and `.items`, which stream every page of the result as
 * it is read.
 *
 * The host gets its own Machine to Machine application with the
 * `read:organization_group_roles` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `GET /organizations/{organization_id}/groups/{group_id}/roles`. The
 * request and response are the Management API's, as `@distilled.cloud/auth0`
 * types them (`GetOrganizationGroupRolesRequest`).
 *
 * ### List organization group roles
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listOrganizationGroupRoles = yield* Auth0.ListOrganizationGroupRoles(MyOrganization);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listOrganizationGroupRoles({ group_id: "grp_3KbcfsfcwV9XMR8yNBfDFP" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListOrganizationGroupRolesHttp));
 * ```
 *
 * @binding
 * @product Organizations
 */
export interface ListOrganizationGroupRoles extends Binding.Service<
  ListOrganizationGroupRoles,
  "Auth0.ListOrganizationGroupRoles",
  (organization: Organization) => Effect.Effect<ListOrganizationGroupRolesClient>
> {}

export const ListOrganizationGroupRoles = Binding.Service<ListOrganizationGroupRoles>(
  "Auth0.ListOrganizationGroupRoles",
);
