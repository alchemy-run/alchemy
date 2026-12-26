import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { AddOrganizationMembers } from "./AddOrganizationMembers.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import type { Organization } from "./Organization.ts";

/**
 * {@link AddOrganizationMembers} over the Management API (`POST /organizations/{id}/members`), with
 * the host's own Machine to Machine application.
 */
export const AddOrganizationMembersHttp = Layer.effect(
  AddOrganizationMembers,
  makeOperationHttpBinding({
    tag: "Auth0.AddOrganizationMembers",
    operation: auth0.postMembers,
    scopes: ["create:organization_members"],
    inject: [{ field: "id", value: (organization: Organization) => organization.organizationId }],
  }),
);
