import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListOrganizationGroupRoles } from "./ListOrganizationGroupRoles.ts";
import type { Organization } from "./Organization.ts";

/**
 * {@link ListOrganizationGroupRoles} over the Management API (`GET /organizations/{organization_id}/groups/{group_id}/roles`), with
 * the host's own Machine to Machine application.
 */
export const ListOrganizationGroupRolesHttp = Layer.effect(
  ListOrganizationGroupRoles,
  makeOperationHttpBinding({
    tag: "Auth0.ListOrganizationGroupRoles",
    operation: auth0.getOrganizationGroupRoles,
    scopes: ["read:organization_group_roles"],
    inject: [
      {
        field: "organization_id",
        value: (organization: Organization) => organization.organizationId,
      },
    ],
  }),
);
