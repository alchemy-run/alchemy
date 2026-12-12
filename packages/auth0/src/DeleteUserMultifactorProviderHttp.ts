import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { DeleteUserMultifactorProvider } from "./DeleteUserMultifactorProvider.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link DeleteUserMultifactorProvider} over the Management API (`DELETE /users/{id}/multifactor/{provider}`), with
 * the host's own Machine to Machine application.
 */
export const DeleteUserMultifactorProviderHttp = Layer.effect(
  DeleteUserMultifactorProvider,
  makeOperationHttpBinding({
    tag: "Auth0.DeleteUserMultifactorProvider",
    operation: auth0.deleteMultifactorByProvider,
    scopes: ["update:users"],
  }),
);
