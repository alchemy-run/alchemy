import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import type { Organization } from "./Organization.ts";
import { RemoveOrganizationGroupRoles } from "./RemoveOrganizationGroupRoles.ts";

/**
 * {@link RemoveOrganizationGroupRoles} over the Management API (`DELETE /organizations/{organization_id}/groups/{group_id}/roles`), with
 * the host's own Machine to Machine application.
 */
export const RemoveOrganizationGroupRolesHttp = Layer.effect(
  RemoveOrganizationGroupRoles,
  makeOperationHttpBinding({
    tag: "Auth0.RemoveOrganizationGroupRoles",
    operation: auth0.deleteOrganizationGroupRoles,
    scopes: ["delete:organization_group_roles"],
    inject: [
      {
        field: "organization_id",
        value: (organization: Organization) => organization.organizationId,
      },
    ],
  }),
);
