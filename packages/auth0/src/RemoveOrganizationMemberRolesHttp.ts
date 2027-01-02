import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import type { Organization } from "./Organization.ts";
import { RemoveOrganizationMemberRoles } from "./RemoveOrganizationMemberRoles.ts";

/**
 * {@link RemoveOrganizationMemberRoles} over the Management API (`DELETE /organizations/{id}/members/{user_id}/roles`), with
 * the host's own Machine to Machine application.
 */
export const RemoveOrganizationMemberRolesHttp = Layer.effect(
  RemoveOrganizationMemberRoles,
  makeOperationHttpBinding({
    tag: "Auth0.RemoveOrganizationMemberRoles",
    operation: auth0.deleteOrganizationMemberRoles,
    scopes: ["delete:organization_member_roles"],
    inject: [{ field: "id", value: (organization: Organization) => organization.organizationId }],
  }),
);
