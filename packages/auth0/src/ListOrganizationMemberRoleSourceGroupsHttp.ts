import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListOrganizationMemberRoleSourceGroups } from "./ListOrganizationMemberRoleSourceGroups.ts";
import type { Organization } from "./Organization.ts";

/**
 * {@link ListOrganizationMemberRoleSourceGroups} over the Management API (`GET /organizations/{id}/members/{user_id}/effective-roles/sources/groups`), with
 * the host's own Machine to Machine application.
 */
export const ListOrganizationMemberRoleSourceGroupsHttp = Layer.effect(
  ListOrganizationMemberRoleSourceGroups,
  makeOperationHttpBinding({
    tag: "Auth0.ListOrganizationMemberRoleSourceGroups",
    operation: auth0.getOrganizationMemberRoleSourceGroups,
    scopes: ["read:organization_member_role_source_groups"],
    inject: [{ field: "id", value: (organization: Organization) => organization.organizationId }],
  }),
);
