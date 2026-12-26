import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { Organization } from "./Organization.ts";

/** The runtime client of {@link ListOrganizationGroups}. */
export type ListOrganizationGroupsClient = OperationClient<
  typeof auth0.getOrganizationGroups,
  "organization_id"
>;

/**
 * List the groups that are assigned to the organization. Lists the groups
 * that are assigned to the specified organization.
 *
 * Bind it to the organization; the returned client fills `organization_id`
 * with the organization's ID and takes the rest of the request. The client
 * also has `.pages` and `.items`, which stream every page of the result as
 * it is read.
 *
 * The host gets its own Machine to Machine application with the
 * `read:organization_groups` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `GET /organizations/{organization_id}/groups`. The request and
 * response are the Management API's, as `@distilled.cloud/auth0` types them
 * (`GetOrganizationGroupsRequest`).
 *
 * ### List organization groups
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listOrganizationGroups = yield* Auth0.ListOrganizationGroups(MyOrganization);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listOrganizationGroups();
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListOrganizationGroupsHttp));
 * ```
 *
 * @binding
 * @product Organizations
 */
export interface ListOrganizationGroups extends Binding.Service<
  ListOrganizationGroups,
  "Auth0.ListOrganizationGroups",
  (organization: Organization) => Effect.Effect<ListOrganizationGroupsClient>
> {}

export const ListOrganizationGroups = Binding.Service<ListOrganizationGroups>(
  "Auth0.ListOrganizationGroups",
);
