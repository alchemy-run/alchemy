import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListOrganizationMemberRoles } from "./ListOrganizationMemberRoles.ts";
import type { Organization } from "./Organization.ts";

/**
 * {@link ListOrganizationMemberRoles} over the Management API (`GET /organizations/{id}/members/{user_id}/roles`), with
 * the host's own Machine to Machine application.
 */
export const ListOrganizationMemberRolesHttp = Layer.effect(
  ListOrganizationMemberRoles,
  makeOperationHttpBinding({
    tag: "Auth0.ListOrganizationMemberRoles",
    operation: auth0.getOrganizationMemberRoles,
    scopes: ["read:organization_member_roles"],
    inject: [{ field: "id", value: (organization: Organization) => organization.organizationId }],
  }),
);
