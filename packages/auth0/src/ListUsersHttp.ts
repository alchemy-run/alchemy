import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListUsers } from "./ListUsers.ts";

/**
 * {@link ListUsers} over the Management API (`GET /users`), with
 * the host's own Machine to Machine application.
 */
export const ListUsersHttp = Layer.effect(
  ListUsers,
  makeOperationHttpBinding({
    tag: "Auth0.ListUsers",
    operation: auth0.getUsers,
    scopes: ["read:users"],
  }),
);
