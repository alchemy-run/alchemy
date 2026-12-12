import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ReplaceUserAuthenticationMethods } from "./ReplaceUserAuthenticationMethods.ts";

/**
 * {@link ReplaceUserAuthenticationMethods} over the Management API (`PUT /users/{id}/authentication-methods`), with
 * the host's own Machine to Machine application.
 */
export const ReplaceUserAuthenticationMethodsHttp = Layer.effect(
  ReplaceUserAuthenticationMethods,
  makeOperationHttpBinding({
    tag: "Auth0.ReplaceUserAuthenticationMethods",
    operation: auth0.putAuthenticationMethods,
    scopes: ["update:authentication_methods"],
  }),
);
