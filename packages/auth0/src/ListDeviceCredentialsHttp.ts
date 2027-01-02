import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListDeviceCredentials } from "./ListDeviceCredentials.ts";

/**
 * {@link ListDeviceCredentials} over the Management API (`GET /device-credentials`), with
 * the host's own Machine to Machine application.
 */
export const ListDeviceCredentialsHttp = Layer.effect(
  ListDeviceCredentials,
  makeOperationHttpBinding({
    tag: "Auth0.ListDeviceCredentials",
    operation: auth0.getDeviceCredentials,
    scopes: ["read:device_credentials"],
  }),
);
