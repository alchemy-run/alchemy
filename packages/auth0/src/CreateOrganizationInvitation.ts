import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { Organization } from "./Organization.ts";

/** The runtime client of {@link CreateOrganizationInvitation}. */
export type CreateOrganizationInvitationClient = OperationClient<
  typeof auth0.postInvitations,
  "id"
>;

/**
 * Create invitations to an organization. Create a user invitation for a
 * specific Organization. Upon creation, the listed user receives an email
 * inviting them to join the Organization. To learn more about Organization
 * invitations, review [Invite Organization
 * Members](https://auth0.com/docs/manage-users/organizations/configure-organizations/invite-members).
 *
 * Bind it to the organization; the returned client fills `id` with the
 * organization's ID and takes the rest of the request.
 *
 * The host gets its own Machine to Machine application with the
 * `create:organization_invitations` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `POST /organizations/{id}/invitations`. The request and response are
 * the Management API's, as `@distilled.cloud/auth0` types them
 * (`PostInvitationsRequest`).
 *
 * ### Create organization invitation
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const createOrganizationInvitation = yield* Auth0.CreateOrganizationInvitation(MyOrganization);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* createOrganizationInvitation({
 *         inviter: { name: "Ada" },
 *         invitee: { email: "grace@example.com" },
 *         client_id: "AaiyAPdpYdesoKnqjj8HJqRn4T5titww",
 *       });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.CreateOrganizationInvitationHttp));
 * ```
 *
 * @binding
 * @product Organizations
 */
export interface CreateOrganizationInvitation extends Binding.Service<
  CreateOrganizationInvitation,
  "Auth0.CreateOrganizationInvitation",
  (organization: Organization) => Effect.Effect<CreateOrganizationInvitationClient>
> {}

export const CreateOrganizationInvitation = Binding.Service<CreateOrganizationInvitation>(
  "Auth0.CreateOrganizationInvitation",
);
