import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import type { Client } from "./Client.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { RotateClientSecret } from "./RotateClientSecret.ts";

/**
 * {@link RotateClientSecret} over the Management API (`POST /clients/{id}/rotate-secret`), with
 * the host's own Machine to Machine application.
 */
export const RotateClientSecretHttp = Layer.effect(
  RotateClientSecret,
  makeOperationHttpBinding({
    tag: "Auth0.RotateClientSecret",
    operation: auth0.postRotateSecret,
    scopes: ["update:client_keys"],
    inject: [{ field: "id", value: (client: Client) => client.clientId }],
  }),
);
