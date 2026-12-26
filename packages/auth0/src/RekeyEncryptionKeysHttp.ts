import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { RekeyEncryptionKeys } from "./RekeyEncryptionKeys.ts";

/**
 * {@link RekeyEncryptionKeys} over the Management API (`POST /keys/encryption/rekey`), with
 * the host's own Machine to Machine application.
 */
export const RekeyEncryptionKeysHttp = Layer.effect(
  RekeyEncryptionKeys,
  makeOperationHttpBinding({
    tag: "Auth0.RekeyEncryptionKeys",
    operation: auth0.postEncryptionRekey,
    scopes: ["create:encryption_keys"],
  }),
);
