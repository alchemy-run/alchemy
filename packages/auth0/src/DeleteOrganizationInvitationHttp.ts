import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { DeleteOrganizationInvitation } from "./DeleteOrganizationInvitation.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import type { Organization } from "./Organization.ts";

/**
 * {@link DeleteOrganizationInvitation} over the Management API (`DELETE /organizations/{id}/invitations/{invitation_id}`), with
 * the host's own Machine to Machine application.
 */
export const DeleteOrganizationInvitationHttp = Layer.effect(
  DeleteOrganizationInvitation,
  makeOperationHttpBinding({
    tag: "Auth0.DeleteOrganizationInvitation",
    operation: auth0.deleteInvitationsByInvitationId,
    scopes: ["delete:organization_invitations"],
    inject: [{ field: "id", value: (organization: Organization) => organization.organizationId }],
  }),
);
