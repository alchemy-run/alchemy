import * as auth0 from "@distilled.cloud/auth0/unstable/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListOrganizationRoleGroups } from "./ListOrganizationRoleGroups.ts";
import type { Organization } from "./Organization.ts";

/**
 * {@link ListOrganizationRoleGroups} over the Management API (`GET /organizations/{organization_id}/roles/{role_id}/groups`), with
 * the host's own Machine to Machine application.
 */
export const ListOrganizationRoleGroupsHttp = Layer.effect(
  ListOrganizationRoleGroups,
  makeOperationHttpBinding({
    tag: "Auth0.ListOrganizationRoleGroups",
    operation: auth0.getOrganizationRoleGroups,
    scopes: ["read:roles", "read:organization_groups"],
    inject: [
      {
        field: "organization_id",
        value: (organization: Organization) => organization.organizationId,
      },
    ],
  }),
);
