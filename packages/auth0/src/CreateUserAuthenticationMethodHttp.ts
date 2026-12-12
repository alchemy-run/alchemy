import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { CreateUserAuthenticationMethod } from "./CreateUserAuthenticationMethod.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link CreateUserAuthenticationMethod} over the Management API (`POST /users/{id}/authentication-methods`), with
 * the host's own Machine to Machine application.
 */
export const CreateUserAuthenticationMethodHttp = Layer.effect(
  CreateUserAuthenticationMethod,
  makeOperationHttpBinding({
    tag: "Auth0.CreateUserAuthenticationMethod",
    operation: auth0.postAuthenticationMethods,
    scopes: ["create:authentication_methods"],
  }),
);
