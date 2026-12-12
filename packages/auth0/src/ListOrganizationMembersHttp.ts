import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListOrganizationMembers } from "./ListOrganizationMembers.ts";
import type { Organization } from "./Organization.ts";

/**
 * {@link ListOrganizationMembers} over the Management API (`GET /organizations/{id}/members`), with
 * the host's own Machine to Machine application.
 */
export const ListOrganizationMembersHttp = Layer.effect(
  ListOrganizationMembers,
  makeOperationHttpBinding({
    tag: "Auth0.ListOrganizationMembers",
    operation: auth0.getOrganizationMembers,
    scopes: ["read:organization_members"],
    inject: [{ field: "id", value: (organization: Organization) => organization.organizationId }],
  }),
);
