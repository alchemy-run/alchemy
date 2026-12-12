import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { AssignRoleUsers } from "./AssignRoleUsers.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import type { Role } from "./Role.ts";

/**
 * {@link AssignRoleUsers} over the Management API (`POST /roles/{id}/users`), with
 * the host's own Machine to Machine application.
 */
export const AssignRoleUsersHttp = Layer.effect(
  AssignRoleUsers,
  makeOperationHttpBinding({
    tag: "Auth0.AssignRoleUsers",
    operation: auth0.createRoleUser,
    scopes: ["create:role_members"],
    inject: [{ field: "id", value: (role: Role) => role.roleId }],
  }),
);
