import * as auth0 from "@distilled.cloud/auth0/unstable/auth0";
import * as Layer from "effect/Layer";
import { GetUserConsentSigningKey } from "./GetUserConsentSigningKey.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link GetUserConsentSigningKey} over the Management API (`GET /users/{id}/consent-signing-keys/{kid}`), with
 * the host's own Machine to Machine application.
 */
export const GetUserConsentSigningKeyHttp = Layer.effect(
  GetUserConsentSigningKey,
  makeOperationHttpBinding({
    tag: "Auth0.GetUserConsentSigningKey",
    operation: auth0.getUserConsentSigningKey,
    scopes: ["read:users"],
  }),
);
