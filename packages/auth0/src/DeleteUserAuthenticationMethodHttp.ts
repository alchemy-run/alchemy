import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { DeleteUserAuthenticationMethod } from "./DeleteUserAuthenticationMethod.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link DeleteUserAuthenticationMethod} over the Management API (`DELETE /users/{id}/authentication-methods/{authentication_method_id}`), with
 * the host's own Machine to Machine application.
 */
export const DeleteUserAuthenticationMethodHttp = Layer.effect(
  DeleteUserAuthenticationMethod,
  makeOperationHttpBinding({
    tag: "Auth0.DeleteUserAuthenticationMethod",
    operation: auth0.deleteAuthenticationMethodsByAuthenticationMethodId,
    scopes: ["delete:authentication_methods"],
  }),
);
