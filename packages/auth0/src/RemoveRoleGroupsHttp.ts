import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { RemoveRoleGroups } from "./RemoveRoleGroups.ts";
import type { Role } from "./Role.ts";

/**
 * {@link RemoveRoleGroups} over the Management API (`DELETE /roles/{id}/groups`), with
 * the host's own Machine to Machine application.
 */
export const RemoveRoleGroupsHttp = Layer.effect(
  RemoveRoleGroups,
  makeOperationHttpBinding({
    tag: "Auth0.RemoveRoleGroups",
    operation: auth0.deleteRoleGroups,
    scopes: ["delete:group_roles"],
    inject: [{ field: "id", value: (role: Role) => role.roleId }],
  }),
);
