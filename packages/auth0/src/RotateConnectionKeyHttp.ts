import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import type { Connection } from "./Connection.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { RotateConnectionKey } from "./RotateConnectionKey.ts";

/**
 * {@link RotateConnectionKey} over the Management API (`POST /connections/{id}/keys/rotate`), with
 * the host's own Machine to Machine application.
 */
export const RotateConnectionKeyHttp = Layer.effect(
  RotateConnectionKey,
  makeOperationHttpBinding({
    tag: "Auth0.RotateConnectionKey",
    operation: auth0.postRotate,
    scopes: ["create:connections_keys", "update:connections_keys"],
    inject: [{ field: "id", value: (connection: Connection) => connection.connectionId }],
  }),
);
