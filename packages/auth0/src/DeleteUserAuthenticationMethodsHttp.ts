import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { DeleteUserAuthenticationMethods } from "./DeleteUserAuthenticationMethods.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link DeleteUserAuthenticationMethods} over the Management API (`DELETE /users/{id}/authentication-methods`), with
 * the host's own Machine to Machine application.
 */
export const DeleteUserAuthenticationMethodsHttp = Layer.effect(
  DeleteUserAuthenticationMethods,
  makeOperationHttpBinding({
    tag: "Auth0.DeleteUserAuthenticationMethods",
    operation: auth0.deleteAuthenticationMethods,
    scopes: ["delete:authentication_methods"],
  }),
);
