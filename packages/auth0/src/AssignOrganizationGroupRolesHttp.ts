import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { AssignOrganizationGroupRoles } from "./AssignOrganizationGroupRoles.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import type { Organization } from "./Organization.ts";

/**
 * {@link AssignOrganizationGroupRoles} over the Management API (`POST /organizations/{organization_id}/groups/{group_id}/roles`), with
 * the host's own Machine to Machine application.
 */
export const AssignOrganizationGroupRolesHttp = Layer.effect(
  AssignOrganizationGroupRoles,
  makeOperationHttpBinding({
    tag: "Auth0.AssignOrganizationGroupRoles",
    operation: auth0.createOrganizationGroupRole,
    scopes: ["create:organization_group_roles"],
    inject: [
      {
        field: "organization_id",
        value: (organization: Organization) => organization.organizationId,
      },
    ],
  }),
);
