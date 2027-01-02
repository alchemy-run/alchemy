import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListUserOrganizations } from "./ListUserOrganizations.ts";

/**
 * {@link ListUserOrganizations} over the Management API (`GET /users/{id}/organizations`), with
 * the host's own Machine to Machine application.
 */
export const ListUserOrganizationsHttp = Layer.effect(
  ListUserOrganizations,
  makeOperationHttpBinding({
    tag: "Auth0.ListUserOrganizations",
    operation: auth0.getUserOrganizations,
    scopes: ["read:organizations"],
  }),
);
