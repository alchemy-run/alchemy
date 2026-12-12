import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { RemoveUserPermissions } from "./RemoveUserPermissions.ts";

/**
 * {@link RemoveUserPermissions} over the Management API (`DELETE /users/{id}/permissions`), with
 * the host's own Machine to Machine application.
 */
export const RemoveUserPermissionsHttp = Layer.effect(
  RemoveUserPermissions,
  makeOperationHttpBinding({
    tag: "Auth0.RemoveUserPermissions",
    operation: auth0.deletePermissions,
    scopes: ["update:users"],
  }),
);
