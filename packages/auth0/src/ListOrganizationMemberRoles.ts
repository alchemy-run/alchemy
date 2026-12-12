import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { Organization } from "./Organization.ts";

/** The runtime client of {@link ListOrganizationMemberRoles}. */
export type ListOrganizationMemberRolesClient = OperationClient<
  typeof auth0.getOrganizationMemberRoles,
  "id"
>;

/**
 * Get user roles assigned to an Organization member. Retrieve detailed list
 * of roles assigned to a given user within the context of a specific
 * Organization.
 *
 * Bind it to the organization; the returned client fills `id` with the
 * organization's ID and takes the rest of the request. The client also has
 * `.pages` and `.items`, which stream every page of the result as it is
 * read.
 *
 * The host gets its own Machine to Machine application with the
 * `read:organization_member_roles` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `GET /organizations/{id}/members/{user_id}/roles`. The request and
 * response are the Management API's, as `@distilled.cloud/auth0` types them
 * (`GetOrganizationMemberRolesRequest`).
 *
 * ### List organization member roles
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listOrganizationMemberRoles = yield* Auth0.ListOrganizationMemberRoles(MyOrganization);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listOrganizationMemberRoles({ user_id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListOrganizationMemberRolesHttp));
 * ```
 *
 * @binding
 * @product Organizations
 */
export interface ListOrganizationMemberRoles extends Binding.Service<
  ListOrganizationMemberRoles,
  "Auth0.ListOrganizationMemberRoles",
  (organization: Organization) => Effect.Effect<ListOrganizationMemberRolesClient>
> {}

export const ListOrganizationMemberRoles = Binding.Service<ListOrganizationMemberRoles>(
  "Auth0.ListOrganizationMemberRoles",
);
