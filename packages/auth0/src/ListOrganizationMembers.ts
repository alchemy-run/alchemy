import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { Organization } from "./Organization.ts";

/** The runtime client of {@link ListOrganizationMembers}. */
export type ListOrganizationMembersClient = OperationClient<
  typeof auth0.getOrganizationMembers,
  "id"
>;

/**
 * Get members who belong to an organization. List organization members. This
 * endpoint is subject to eventual consistency. New users may not be
 * immediately included in the response and deleted users may not be
 * immediately removed from it.
 *
 * Bind it to the organization; the returned client fills `id` with the
 * organization's ID and takes the rest of the request. The client also has
 * `.pages` and `.items`, which stream every page of the result as it is
 * read.
 *
 * The host gets its own Machine to Machine application with the
 * `read:organization_members` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `GET /organizations/{id}/members`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`GetOrganizationMembersRequest`).
 *
 * ### List organization members
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listOrganizationMembers = yield* Auth0.ListOrganizationMembers(MyOrganization);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listOrganizationMembers();
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListOrganizationMembersHttp));
 * ```
 *
 * @binding
 * @product Organizations
 */
export interface ListOrganizationMembers extends Binding.Service<
  ListOrganizationMembers,
  "Auth0.ListOrganizationMembers",
  (organization: Organization) => Effect.Effect<ListOrganizationMembersClient>
> {}

export const ListOrganizationMembers = Binding.Service<ListOrganizationMembers>(
  "Auth0.ListOrganizationMembers",
);
