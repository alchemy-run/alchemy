import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { AssignGroupRoles } from "./AssignGroupRoles.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import type { Role } from "./Role.ts";

/**
 * {@link AssignGroupRoles} over the Management API (`POST /groups/{id}/roles`), with
 * the host's own Machine to Machine application.
 */
export const AssignGroupRolesHttp = Layer.effect(
  AssignGroupRoles,
  makeOperationHttpBinding({
    tag: "Auth0.AssignGroupRoles",
    operation: auth0.createGroupRole,
    scopes: ["create:group_roles"],
    inject: [{ field: "roles", value: (role: Role) => role.roleId, list: true }],
  }),
);
