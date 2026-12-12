import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListRoleGroups } from "./ListRoleGroups.ts";
import type { Role } from "./Role.ts";

/**
 * {@link ListRoleGroups} over the Management API (`GET /roles/{id}/groups`), with
 * the host's own Machine to Machine application.
 */
export const ListRoleGroupsHttp = Layer.effect(
  ListRoleGroups,
  makeOperationHttpBinding({
    tag: "Auth0.ListRoleGroups",
    operation: auth0.getRoleGroups,
    scopes: ["read:group_roles"],
    inject: [{ field: "id", value: (role: Role) => role.roleId }],
  }),
);
