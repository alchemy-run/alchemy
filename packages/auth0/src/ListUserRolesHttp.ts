import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListUserRoles } from "./ListUserRoles.ts";

/**
 * {@link ListUserRoles} over the Management API (`GET /users/{id}/roles`), with
 * the host's own Machine to Machine application.
 */
export const ListUserRolesHttp = Layer.effect(
  ListUserRoles,
  makeOperationHttpBinding({
    tag: "Auth0.ListUserRoles",
    operation: auth0.getUserRoles,
    scopes: ["read:users", "read:roles"],
  }),
);
