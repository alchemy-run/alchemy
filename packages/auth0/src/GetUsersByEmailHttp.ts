import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { GetUsersByEmail } from "./GetUsersByEmail.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link GetUsersByEmail} over the Management API (`GET /users-by-email`), with
 * the host's own Machine to Machine application.
 */
export const GetUsersByEmailHttp = Layer.effect(
  GetUsersByEmail,
  makeOperationHttpBinding({
    tag: "Auth0.GetUsersByEmail",
    operation: auth0.getUsersByEmail,
    scopes: ["read:users"],
  }),
);
