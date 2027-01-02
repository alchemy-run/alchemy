import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListGroupMembers } from "./ListGroupMembers.ts";

/**
 * {@link ListGroupMembers} over the Management API (`GET /groups/{id}/members`), with
 * the host's own Machine to Machine application.
 */
export const ListGroupMembersHttp = Layer.effect(
  ListGroupMembers,
  makeOperationHttpBinding({
    tag: "Auth0.ListGroupMembers",
    operation: auth0.getGroupMembers,
    scopes: ["read:group_members"],
  }),
);
