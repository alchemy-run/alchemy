import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListGroupRoles } from "./ListGroupRoles.ts";

/**
 * {@link ListGroupRoles} over the Management API (`GET /groups/{id}/roles`), with
 * the host's own Machine to Machine application.
 */
export const ListGroupRolesHttp = Layer.effect(
  ListGroupRoles,
  makeOperationHttpBinding({
    tag: "Auth0.ListGroupRoles",
    operation: auth0.getGroupRoles,
    scopes: ["read:group_roles"],
  }),
);
