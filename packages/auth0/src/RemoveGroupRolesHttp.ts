import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { RemoveGroupRoles } from "./RemoveGroupRoles.ts";
import type { Role } from "./Role.ts";

/**
 * {@link RemoveGroupRoles} over the Management API (`DELETE /groups/{id}/roles`), with
 * the host's own Machine to Machine application.
 */
export const RemoveGroupRolesHttp = Layer.effect(
  RemoveGroupRoles,
  makeOperationHttpBinding({
    tag: "Auth0.RemoveGroupRoles",
    operation: auth0.deleteGroupRoles,
    scopes: ["delete:group_roles"],
    inject: [{ field: "roles", value: (role: Role) => role.roleId, list: true }],
  }),
);
