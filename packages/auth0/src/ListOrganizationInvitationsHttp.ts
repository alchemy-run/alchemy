import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListOrganizationInvitations } from "./ListOrganizationInvitations.ts";
import type { Organization } from "./Organization.ts";

/**
 * {@link ListOrganizationInvitations} over the Management API (`GET /organizations/{id}/invitations`), with
 * the host's own Machine to Machine application.
 */
export const ListOrganizationInvitationsHttp = Layer.effect(
  ListOrganizationInvitations,
  makeOperationHttpBinding({
    tag: "Auth0.ListOrganizationInvitations",
    operation: auth0.getInvitations,
    scopes: ["read:organization_invitations"],
    inject: [{ field: "id", value: (organization: Organization) => organization.organizationId }],
  }),
);
