import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { AssignUserPermissions } from "./AssignUserPermissions.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link AssignUserPermissions} over the Management API (`POST /users/{id}/permissions`), with
 * the host's own Machine to Machine application.
 */
export const AssignUserPermissionsHttp = Layer.effect(
  AssignUserPermissions,
  makeOperationHttpBinding({
    tag: "Auth0.AssignUserPermissions",
    operation: auth0.postPermissions,
    scopes: ["update:users"],
  }),
);
