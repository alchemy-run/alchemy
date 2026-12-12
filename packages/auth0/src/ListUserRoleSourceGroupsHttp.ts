import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListUserRoleSourceGroups } from "./ListUserRoleSourceGroups.ts";

/**
 * {@link ListUserRoleSourceGroups} over the Management API (`GET /users/{id}/effective-roles/sources/groups`), with
 * the host's own Machine to Machine application.
 */
export const ListUserRoleSourceGroupsHttp = Layer.effect(
  ListUserRoleSourceGroups,
  makeOperationHttpBinding({
    tag: "Auth0.ListUserRoleSourceGroups",
    operation: auth0.getUserRoleSourceGroups,
    scopes: ["read:user_role_source_groups"],
  }),
);
