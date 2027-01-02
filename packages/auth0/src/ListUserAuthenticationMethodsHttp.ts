import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListUserAuthenticationMethods } from "./ListUserAuthenticationMethods.ts";

/**
 * {@link ListUserAuthenticationMethods} over the Management API (`GET /users/{id}/authentication-methods`), with
 * the host's own Machine to Machine application.
 */
export const ListUserAuthenticationMethodsHttp = Layer.effect(
  ListUserAuthenticationMethods,
  makeOperationHttpBinding({
    tag: "Auth0.ListUserAuthenticationMethods",
    operation: auth0.getAuthenticationMethods,
    scopes: ["read:authentication_methods"],
  }),
);
