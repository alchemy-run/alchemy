import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { CreateDeviceCredential } from "./CreateDeviceCredential.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link CreateDeviceCredential} over the Management API (`POST /device-credentials`), with
 * the host's own Machine to Machine application.
 */
export const CreateDeviceCredentialHttp = Layer.effect(
  CreateDeviceCredential,
  makeOperationHttpBinding({
    tag: "Auth0.CreateDeviceCredential",
    operation: auth0.createDeviceCredentials,
    scopes: ["create:current_user_device_credentials"],
  }),
);
