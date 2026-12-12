import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListSigningKeys } from "./ListSigningKeys.ts";

/**
 * {@link ListSigningKeys} over the Management API (`GET /keys/signing`), with
 * the host's own Machine to Machine application.
 */
export const ListSigningKeysHttp = Layer.effect(
  ListSigningKeys,
  makeOperationHttpBinding({
    tag: "Auth0.ListSigningKeys",
    operation: auth0.getSigningKeys,
    scopes: ["read:signing_keys"],
  }),
);
