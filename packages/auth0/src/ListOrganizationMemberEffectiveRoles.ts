import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { Organization } from "./Organization.ts";

/** The runtime client of {@link ListOrganizationMemberEffectiveRoles}. */
export type ListOrganizationMemberEffectiveRolesClient = OperationClient<
  typeof auth0.getOrganizationMemberEffectiveRoles,
  "id"
>;

/**
 * List organization member effective roles. Lists the roles assigned to an
 * organization member directly or through group membership.
 *
 * Bind it to the organization; the returned client fills `id` with the
 * organization's ID and takes the rest of the request. The client also has
 * `.pages` and `.items`, which stream every page of the result as it is
 * read.
 *
 * The host gets its own Machine to Machine application with the
 * `read:organization_member_effective_roles` scope on the Management API
 * (see `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the
 * token is not limited to one object.
 *
 * Calls `GET /organizations/{id}/members/{user_id}/effective-roles`. The
 * request and response are the Management API's, as `@distilled.cloud/auth0`
 * types them (`GetOrganizationMemberEffectiveRolesRequest`).
 *
 * ### List organization member effective roles
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listOrganizationMemberEffectiveRoles = yield* Auth0.ListOrganizationMemberEffectiveRoles(MyOrganization);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listOrganizationMemberEffectiveRoles({ user_id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListOrganizationMemberEffectiveRolesHttp));
 * ```
 *
 * @binding
 * @product Organizations
 */
export interface ListOrganizationMemberEffectiveRoles extends Binding.Service<
  ListOrganizationMemberEffectiveRoles,
  "Auth0.ListOrganizationMemberEffectiveRoles",
  (organization: Organization) => Effect.Effect<ListOrganizationMemberEffectiveRolesClient>
> {}

export const ListOrganizationMemberEffectiveRoles =
  Binding.Service<ListOrganizationMemberEffectiveRoles>(
    "Auth0.ListOrganizationMemberEffectiveRoles",
  );
