import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { AssignRoleGroups } from "./AssignRoleGroups.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import type { Role } from "./Role.ts";

/**
 * {@link AssignRoleGroups} over the Management API (`POST /roles/{id}/groups`), with
 * the host's own Machine to Machine application.
 */
export const AssignRoleGroupsHttp = Layer.effect(
  AssignRoleGroups,
  makeOperationHttpBinding({
    tag: "Auth0.AssignRoleGroups",
    operation: auth0.createRoleGroup,
    scopes: ["create:group_roles"],
    inject: [{ field: "id", value: (role: Role) => role.roleId }],
  }),
);
