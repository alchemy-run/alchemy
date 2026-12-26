import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListUserPermissions } from "./ListUserPermissions.ts";

/**
 * {@link ListUserPermissions} over the Management API (`GET /users/{id}/permissions`), with
 * the host's own Machine to Machine application.
 */
export const ListUserPermissionsHttp = Layer.effect(
  ListUserPermissions,
  makeOperationHttpBinding({
    tag: "Auth0.ListUserPermissions",
    operation: auth0.getPermissions,
    scopes: ["read:users"],
  }),
);
