import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListOrganizationMemberEffectiveRoles } from "./ListOrganizationMemberEffectiveRoles.ts";
import type { Organization } from "./Organization.ts";

/**
 * {@link ListOrganizationMemberEffectiveRoles} over the Management API (`GET /organizations/{id}/members/{user_id}/effective-roles`), with
 * the host's own Machine to Machine application.
 */
export const ListOrganizationMemberEffectiveRolesHttp = Layer.effect(
  ListOrganizationMemberEffectiveRoles,
  makeOperationHttpBinding({
    tag: "Auth0.ListOrganizationMemberEffectiveRoles",
    operation: auth0.getOrganizationMemberEffectiveRoles,
    scopes: ["read:organization_member_effective_roles"],
    inject: [{ field: "id", value: (organization: Organization) => organization.organizationId }],
  }),
);
