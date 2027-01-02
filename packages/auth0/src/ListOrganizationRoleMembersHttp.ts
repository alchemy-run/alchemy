import * as auth0 from "@distilled.cloud/auth0/unstable/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListOrganizationRoleMembers } from "./ListOrganizationRoleMembers.ts";
import type { Organization } from "./Organization.ts";

/**
 * {@link ListOrganizationRoleMembers} over the Management API (`GET /organizations/{id}/roles/{role_id}/members`), with
 * the host's own Machine to Machine application.
 */
export const ListOrganizationRoleMembersHttp = Layer.effect(
  ListOrganizationRoleMembers,
  makeOperationHttpBinding({
    tag: "Auth0.ListOrganizationRoleMembers",
    operation: auth0.getOrganizationRoleMembers,
    scopes: ["read:roles", "read:organization_members"],
    inject: [{ field: "id", value: (organization: Organization) => organization.organizationId }],
  }),
);
