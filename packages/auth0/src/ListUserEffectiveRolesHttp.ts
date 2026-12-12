import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListUserEffectiveRoles } from "./ListUserEffectiveRoles.ts";

/**
 * {@link ListUserEffectiveRoles} over the Management API (`GET /users/{id}/effective-roles`), with
 * the host's own Machine to Machine application.
 */
export const ListUserEffectiveRolesHttp = Layer.effect(
  ListUserEffectiveRoles,
  makeOperationHttpBinding({
    tag: "Auth0.ListUserEffectiveRoles",
    operation: auth0.getUserEffectiveRoles,
    scopes: ["read:user_effective_roles"],
  }),
);
