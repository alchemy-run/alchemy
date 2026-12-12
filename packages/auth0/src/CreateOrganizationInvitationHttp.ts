import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { CreateOrganizationInvitation } from "./CreateOrganizationInvitation.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import type { Organization } from "./Organization.ts";

/**
 * {@link CreateOrganizationInvitation} over the Management API (`POST /organizations/{id}/invitations`), with
 * the host's own Machine to Machine application.
 */
export const CreateOrganizationInvitationHttp = Layer.effect(
  CreateOrganizationInvitation,
  makeOperationHttpBinding({
    tag: "Auth0.CreateOrganizationInvitation",
    operation: auth0.postInvitations,
    scopes: ["create:organization_invitations"],
    inject: [{ field: "id", value: (organization: Organization) => organization.organizationId }],
  }),
);
