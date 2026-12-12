import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { GetUserAuthenticationMethod } from "./GetUserAuthenticationMethod.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link GetUserAuthenticationMethod} over the Management API (`GET /users/{id}/authentication-methods/{authentication_method_id}`), with
 * the host's own Machine to Machine application.
 */
export const GetUserAuthenticationMethodHttp = Layer.effect(
  GetUserAuthenticationMethod,
  makeOperationHttpBinding({
    tag: "Auth0.GetUserAuthenticationMethod",
    operation: auth0.getAuthenticationMethodsByAuthenticationMethodId,
    scopes: ["read:authentication_methods"],
  }),
);
