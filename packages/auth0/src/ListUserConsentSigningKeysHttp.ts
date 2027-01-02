import * as auth0 from "@distilled.cloud/auth0/unstable/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListUserConsentSigningKeys } from "./ListUserConsentSigningKeys.ts";

/**
 * {@link ListUserConsentSigningKeys} over the Management API (`GET /users/{id}/consent-signing-keys`), with
 * the host's own Machine to Machine application.
 */
export const ListUserConsentSigningKeysHttp = Layer.effect(
  ListUserConsentSigningKeys,
  makeOperationHttpBinding({
    tag: "Auth0.ListUserConsentSigningKeys",
    operation: auth0.getUserConsentSigningKeys,
    scopes: ["read:users"],
  }),
);
