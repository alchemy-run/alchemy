import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { Organization } from "./Organization.ts";

/** The runtime client of {@link GetOrganizationInvitation}. */
export type GetOrganizationInvitationClient = OperationClient<
  typeof auth0.getInvitationsByInvitationId,
  "id"
>;

/**
 * Get a specific invitation to an Organization.
 *
 * Bind it to the organization; the returned client fills `id` with the
 * organization's ID and takes the rest of the request.
 *
 * The host gets its own Machine to Machine application with the
 * `read:organization_invitations` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `GET /organizations/{id}/invitations/{invitation_id}`. The request
 * and response are the Management API's, as `@distilled.cloud/auth0` types
 * them (`GetInvitationsByInvitationIdRequest`).
 *
 * ### Get organization invitation
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const getOrganizationInvitation = yield* Auth0.GetOrganizationInvitation(MyOrganization);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* getOrganizationInvitation({ invitation_id: "uinv_0123456789abcdef" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.GetOrganizationInvitationHttp));
 * ```
 *
 * @binding
 * @product Organizations
 */
export interface GetOrganizationInvitation extends Binding.Service<
  GetOrganizationInvitation,
  "Auth0.GetOrganizationInvitation",
  (organization: Organization) => Effect.Effect<GetOrganizationInvitationClient>
> {}

export const GetOrganizationInvitation = Binding.Service<GetOrganizationInvitation>(
  "Auth0.GetOrganizationInvitation",
);
