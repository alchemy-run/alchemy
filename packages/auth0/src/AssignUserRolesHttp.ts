import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { AssignUserRoles } from "./AssignUserRoles.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import type { Role } from "./Role.ts";

/**
 * {@link AssignUserRoles} over the Management API (`POST /users/{id}/roles`), with
 * the host's own Machine to Machine application.
 */
export const AssignUserRolesHttp = Layer.effect(
  AssignUserRoles,
  makeOperationHttpBinding({
    tag: "Auth0.AssignUserRoles",
    operation: auth0.createUserRole,
    scopes: ["create:role_members"],
    inject: [{ field: "roles", value: (role: Role) => role.roleId, list: true }],
  }),
);
