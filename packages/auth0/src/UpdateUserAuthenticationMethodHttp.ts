import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { UpdateUserAuthenticationMethod } from "./UpdateUserAuthenticationMethod.ts";

/**
 * {@link UpdateUserAuthenticationMethod} over the Management API (`PATCH /users/{id}/authentication-methods/{authentication_method_id}`), with
 * the host's own Machine to Machine application.
 */
export const UpdateUserAuthenticationMethodHttp = Layer.effect(
  UpdateUserAuthenticationMethod,
  makeOperationHttpBinding({
    tag: "Auth0.UpdateUserAuthenticationMethod",
    operation: auth0.patchAuthenticationMethodsByAuthenticationMethodId,
    scopes: ["update:authentication_methods"],
  }),
);
