import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import type { Organization } from "./Organization.ts";
import { RemoveOrganizationMembers } from "./RemoveOrganizationMembers.ts";

/**
 * {@link RemoveOrganizationMembers} over the Management API (`DELETE /organizations/{id}/members`), with
 * the host's own Machine to Machine application.
 */
export const RemoveOrganizationMembersHttp = Layer.effect(
  RemoveOrganizationMembers,
  makeOperationHttpBinding({
    tag: "Auth0.RemoveOrganizationMembers",
    operation: auth0.deleteMembers,
    scopes: ["delete:organization_members"],
    inject: [{ field: "id", value: (organization: Organization) => organization.organizationId }],
  }),
);
