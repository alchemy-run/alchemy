import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { DeleteDeviceCredential } from "./DeleteDeviceCredential.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link DeleteDeviceCredential} over the Management API (`DELETE /device-credentials/{id}`), with
 * the host's own Machine to Machine application.
 */
export const DeleteDeviceCredentialHttp = Layer.effect(
  DeleteDeviceCredential,
  makeOperationHttpBinding({
    tag: "Auth0.DeleteDeviceCredential",
    operation: auth0.deleteDeviceCredentials,
    scopes: ["delete:device_credentials"],
  }),
);
