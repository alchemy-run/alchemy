import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import type { Connection } from "./Connection.ts";
import { GetConnectionStatus } from "./GetConnectionStatus.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link GetConnectionStatus} over the Management API (`GET /connections/{id}/status`), with
 * the host's own Machine to Machine application.
 */
export const GetConnectionStatusHttp = Layer.effect(
  GetConnectionStatus,
  makeOperationHttpBinding({
    tag: "Auth0.GetConnectionStatus",
    operation: auth0.getStatus,
    scopes: ["read:connections"],
    inject: [{ field: "id", value: (connection: Connection) => connection.connectionId }],
  }),
);
