import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { GetOrganization } from "./GetOrganization.ts";
import { makeByIdHttpBinding } from "./internal/BindingHttp.ts";
import type { Organization } from "./Organization.ts";

/**
 * {@link GetOrganization} over the Management API (`GET /organizations/{id}`),
 * with the host's own Machine to Machine application.
 */
export const GetOrganizationHttp = Layer.effect(
  GetOrganization,
  makeByIdHttpBinding({
    tag: "Auth0.GetOrganization",
    operation: auth0.getOrganization,
    scopes: ["read:organizations"],
    id: (organization: Organization) => organization.organizationId,
  }),
);
