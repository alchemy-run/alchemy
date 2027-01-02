import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { Organization } from "./Organization.ts";

/** The runtime client of {@link ListOrganizationInvitations}. */
export type ListOrganizationInvitationsClient = OperationClient<typeof auth0.getInvitations, "id">;

/**
 * Get invitations to an organization. Retrieve a detailed list of
 * invitations sent to users for a specific Organization. The list includes
 * details such as inviter and invitee information, invitation URLs, and
 * dates of creation and expiration. To learn more about Organization
 * invitations, review [Invite Organization
 * Members](https://auth0.com/docs/manage-users/organizations/configure-organizations/invite-members).
 *
 * Bind it to the organization; the returned client fills `id` with the
 * organization's ID and takes the rest of the request. The client also has
 * `.pages` and `.items`, which stream every page of the result as it is
 * read.
 *
 * The host gets its own Machine to Machine application with the
 * `read:organization_invitations` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `GET /organizations/{id}/invitations`. The request and response are
 * the Management API's, as `@distilled.cloud/auth0` types them
 * (`GetInvitationsRequest`).
 *
 * ### List organization invitations
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listOrganizationInvitations = yield* Auth0.ListOrganizationInvitations(MyOrganization);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listOrganizationInvitations();
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListOrganizationInvitationsHttp));
 * ```
 *
 * @binding
 * @product Organizations
 */
export interface ListOrganizationInvitations extends Binding.Service<
  ListOrganizationInvitations,
  "Auth0.ListOrganizationInvitations",
  (organization: Organization) => Effect.Effect<ListOrganizationInvitationsClient>
> {}

export const ListOrganizationInvitations = Binding.Service<ListOrganizationInvitations>(
  "Auth0.ListOrganizationInvitations",
);
