import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListUserGroups } from "./ListUserGroups.ts";

/**
 * {@link ListUserGroups} over the Management API (`GET /users/{id}/groups`), with
 * the host's own Machine to Machine application.
 */
export const ListUserGroupsHttp = Layer.effect(
  ListUserGroups,
  makeOperationHttpBinding({
    tag: "Auth0.ListUserGroups",
    operation: auth0.getUserGroups,
    scopes: ["read:groups"],
  }),
);
