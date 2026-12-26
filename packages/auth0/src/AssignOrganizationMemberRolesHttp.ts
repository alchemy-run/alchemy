import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { AssignOrganizationMemberRoles } from "./AssignOrganizationMemberRoles.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import type { Organization } from "./Organization.ts";

/**
 * {@link AssignOrganizationMemberRoles} over the Management API (`POST /organizations/{id}/members/{user_id}/roles`), with
 * the host's own Machine to Machine application.
 */
export const AssignOrganizationMemberRolesHttp = Layer.effect(
  AssignOrganizationMemberRoles,
  makeOperationHttpBinding({
    tag: "Auth0.AssignOrganizationMemberRoles",
    operation: auth0.createOrganizationMemberRole,
    scopes: ["create:organization_member_roles"],
    inject: [{ field: "id", value: (organization: Organization) => organization.organizationId }],
  }),
);
