import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListUserPermissionRoleSources } from "./ListUserPermissionRoleSources.ts";

/**
 * {@link ListUserPermissionRoleSources} over the Management API (`GET /users/{id}/effective-permissions/sources/effective-roles`), with
 * the host's own Machine to Machine application.
 */
export const ListUserPermissionRoleSourcesHttp = Layer.effect(
  ListUserPermissionRoleSources,
  makeOperationHttpBinding({
    tag: "Auth0.ListUserPermissionRoleSources",
    operation: auth0.getUserEffectivePermissionRoleSources,
    scopes: ["read:user_permission_source_roles"],
  }),
);
