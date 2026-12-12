import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { Organization } from "./Organization.ts";

/** The runtime client of {@link DeleteOrganizationInvitation}. */
export type DeleteOrganizationInvitationClient = OperationClient<
  typeof auth0.deleteInvitationsByInvitationId,
  "id"
>;

/**
 * Delete an invitation to an Organization.
 *
 * Bind it to the organization; the returned client fills `id` with the
 * organization's ID and takes the rest of the request.
 *
 * The host gets its own Machine to Machine application with the
 * `delete:organization_invitations` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `DELETE /organizations/{id}/invitations/{invitation_id}`. The
 * request and response are the Management API's, as `@distilled.cloud/auth0`
 * types them (`DeleteInvitationsByInvitationIdRequest`).
 *
 * ### Delete organization invitation
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const deleteOrganizationInvitation = yield* Auth0.DeleteOrganizationInvitation(MyOrganization);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* deleteOrganizationInvitation({ invitation_id: "uinv_0123456789abcdef" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.DeleteOrganizationInvitationHttp));
 * ```
 *
 * @binding
 * @product Organizations
 */
export interface DeleteOrganizationInvitation extends Binding.Service<
  DeleteOrganizationInvitation,
  "Auth0.DeleteOrganizationInvitation",
  (organization: Organization) => Effect.Effect<DeleteOrganizationInvitationClient>
> {}

export const DeleteOrganizationInvitation = Binding.Service<DeleteOrganizationInvitation>(
  "Auth0.DeleteOrganizationInvitation",
);
