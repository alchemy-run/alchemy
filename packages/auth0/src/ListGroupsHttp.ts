import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListGroups } from "./ListGroups.ts";

/**
 * {@link ListGroups} over the Management API (`GET /groups`), with
 * the host's own Machine to Machine application.
 */
export const ListGroupsHttp = Layer.effect(
  ListGroups,
  makeOperationHttpBinding({
    tag: "Auth0.ListGroups",
    operation: auth0.getGroups,
    scopes: ["read:groups"],
  }),
);
