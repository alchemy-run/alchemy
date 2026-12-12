import * as auth0 from "@distilled.cloud/auth0/unstable/auth0";
import * as Layer from "effect/Layer";
import { DeleteUserConsentSigningKey } from "./DeleteUserConsentSigningKey.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link DeleteUserConsentSigningKey} over the Management API (`DELETE /users/{id}/consent-signing-keys/{kid}`), with
 * the host's own Machine to Machine application.
 */
export const DeleteUserConsentSigningKeyHttp = Layer.effect(
  DeleteUserConsentSigningKey,
  makeOperationHttpBinding({
    tag: "Auth0.DeleteUserConsentSigningKey",
    operation: auth0.deleteUserConsentSigningKey,
    scopes: ["update:users"],
  }),
);
