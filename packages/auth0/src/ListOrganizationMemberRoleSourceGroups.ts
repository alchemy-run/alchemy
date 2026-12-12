import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { Organization } from "./Organization.ts";

/** The runtime client of {@link ListOrganizationMemberRoleSourceGroups}. */
export type ListOrganizationMemberRoleSourceGroupsClient = OperationClient<
  typeof auth0.getOrganizationMemberRoleSourceGroups,
  "id"
>;

/**
 * List organization member role group sources. Lists the groups which grant
 * the org member a given role.
 *
 * Bind it to the organization; the returned client fills `id` with the
 * organization's ID and takes the rest of the request. The client also has
 * `.pages` and `.items`, which stream every page of the result as it is
 * read.
 *
 * The host gets its own Machine to Machine application with the
 * `read:organization_member_role_source_groups` scope on the Management API
 * (see `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the
 * token is not limited to one object.
 *
 * Calls `GET
 * /organizations/{id}/members/{user_id}/effective-roles/sources/groups`. The
 * request and response are the Management API's, as `@distilled.cloud/auth0`
 * types them (`GetOrganizationMemberRoleSourceGroupsRequest`).
 *
 * ### List organization member role source groups
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listOrganizationMemberRoleSourceGroups = yield* Auth0.ListOrganizationMemberRoleSourceGroups(MyOrganization);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listOrganizationMemberRoleSourceGroups({ user_id: "auth0|5f7c8ec7c33c6c004bbafe82", role_id: "rol_0123456789abcdef" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListOrganizationMemberRoleSourceGroupsHttp));
 * ```
 *
 * @binding
 * @product Organizations
 */
export interface ListOrganizationMemberRoleSourceGroups extends Binding.Service<
  ListOrganizationMemberRoleSourceGroups,
  "Auth0.ListOrganizationMemberRoleSourceGroups",
  (organization: Organization) => Effect.Effect<ListOrganizationMemberRoleSourceGroupsClient>
> {}

export const ListOrganizationMemberRoleSourceGroups =
  Binding.Service<ListOrganizationMemberRoleSourceGroups>(
    "Auth0.ListOrganizationMemberRoleSourceGroups",
  );
