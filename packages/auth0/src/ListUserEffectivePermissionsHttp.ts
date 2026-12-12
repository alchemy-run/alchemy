import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListUserEffectivePermissions } from "./ListUserEffectivePermissions.ts";

/**
 * {@link ListUserEffectivePermissions} over the Management API (`GET /users/{id}/effective-permissions`), with
 * the host's own Machine to Machine application.
 */
export const ListUserEffectivePermissionsHttp = Layer.effect(
  ListUserEffectivePermissions,
  makeOperationHttpBinding({
    tag: "Auth0.ListUserEffectivePermissions",
    operation: auth0.getUserEffectivePermissions,
    scopes: ["read:user_effective_permissions"],
  }),
);
