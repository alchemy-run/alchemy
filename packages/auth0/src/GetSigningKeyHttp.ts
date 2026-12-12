import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { GetSigningKey } from "./GetSigningKey.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link GetSigningKey} over the Management API (`GET /keys/signing/{kid}`), with
 * the host's own Machine to Machine application.
 */
export const GetSigningKeyHttp = Layer.effect(
  GetSigningKey,
  makeOperationHttpBinding({
    tag: "Auth0.GetSigningKey",
    operation: auth0.getSigningKey,
    scopes: ["read:signing_keys"],
  }),
);
