import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListRoleUsers } from "./ListRoleUsers.ts";
import type { Role } from "./Role.ts";

/**
 * {@link ListRoleUsers} over the Management API (`GET /roles/{id}/users`), with
 * the host's own Machine to Machine application.
 */
export const ListRoleUsersHttp = Layer.effect(
  ListRoleUsers,
  makeOperationHttpBinding({
    tag: "Auth0.ListRoleUsers",
    operation: auth0.getRoleUser,
    scopes: ["read:role_members"],
    inject: [{ field: "id", value: (role: Role) => role.roleId }],
  }),
);
