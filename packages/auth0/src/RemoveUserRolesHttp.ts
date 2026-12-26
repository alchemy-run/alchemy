import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { RemoveUserRoles } from "./RemoveUserRoles.ts";
import type { Role } from "./Role.ts";

/**
 * {@link RemoveUserRoles} over the Management API (`DELETE /users/{id}/roles`), with
 * the host's own Machine to Machine application.
 */
export const RemoveUserRolesHttp = Layer.effect(
  RemoveUserRoles,
  makeOperationHttpBinding({
    tag: "Auth0.RemoveUserRoles",
    operation: auth0.deleteUserRoles,
    scopes: ["delete:role_members"],
    inject: [{ field: "roles", value: (role: Role) => role.roleId, list: true }],
  }),
);
