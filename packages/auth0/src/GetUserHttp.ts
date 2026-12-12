import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { GetUser } from "./GetUser.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link GetUser} over the Management API (`GET /users/{id}`), with
 * the host's own Machine to Machine application.
 */
export const GetUserHttp = Layer.effect(
  GetUser,
  makeOperationHttpBinding({
    tag: "Auth0.GetUser",
    operation: auth0.getUser,
    scopes: ["read:users"],
  }),
);
