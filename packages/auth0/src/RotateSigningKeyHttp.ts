import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { RotateSigningKey } from "./RotateSigningKey.ts";

/**
 * {@link RotateSigningKey} over the Management API (`POST /keys/signing/rotate`), with
 * the host's own Machine to Machine application.
 */
export const RotateSigningKeyHttp = Layer.effect(
  RotateSigningKey,
  makeOperationHttpBinding({
    tag: "Auth0.RotateSigningKey",
    operation: auth0.postSigningKeys,
    scopes: ["create:signing_keys"],
  }),
);
