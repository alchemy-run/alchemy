import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { GetOrganizationInvitation } from "./GetOrganizationInvitation.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import type { Organization } from "./Organization.ts";

/**
 * {@link GetOrganizationInvitation} over the Management API (`GET /organizations/{id}/invitations/{invitation_id}`), with
 * the host's own Machine to Machine application.
 */
export const GetOrganizationInvitationHttp = Layer.effect(
  GetOrganizationInvitation,
  makeOperationHttpBinding({
    tag: "Auth0.GetOrganizationInvitation",
    operation: auth0.getInvitationsByInvitationId,
    scopes: ["read:organization_invitations"],
    inject: [{ field: "id", value: (organization: Organization) => organization.organizationId }],
  }),
);
