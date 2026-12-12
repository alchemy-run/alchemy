import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListOrganizationGroups } from "./ListOrganizationGroups.ts";
import type { Organization } from "./Organization.ts";

/**
 * {@link ListOrganizationGroups} over the Management API (`GET /organizations/{organization_id}/groups`), with
 * the host's own Machine to Machine application.
 */
export const ListOrganizationGroupsHttp = Layer.effect(
  ListOrganizationGroups,
  makeOperationHttpBinding({
    tag: "Auth0.ListOrganizationGroups",
    operation: auth0.getOrganizationGroups,
    scopes: ["read:organization_groups"],
    inject: [
      {
        field: "organization_id",
        value: (organization: Organization) => organization.organizationId,
      },
    ],
  }),
);
