import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { RevokeSigningKey } from "./RevokeSigningKey.ts";

/**
 * {@link RevokeSigningKey} over the Management API (`PUT /keys/signing/{kid}/revoke`), with
 * the host's own Machine to Machine application.
 */
export const RevokeSigningKeyHttp = Layer.effect(
  RevokeSigningKey,
  makeOperationHttpBinding({
    tag: "Auth0.RevokeSigningKey",
    operation: auth0.putSigningKeys,
    scopes: ["update:signing_keys"],
  }),
);
