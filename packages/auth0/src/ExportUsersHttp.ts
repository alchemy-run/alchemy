import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import type { Connection } from "./Connection.ts";
import { ExportUsers } from "./ExportUsers.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link ExportUsers} over the Management API (`POST /jobs/users-exports`), with
 * the host's own Machine to Machine application.
 */
export const ExportUsersHttp = Layer.effect(
  ExportUsers,
  makeOperationHttpBinding({
    tag: "Auth0.ExportUsers",
    operation: auth0.postUsersExports,
    scopes: ["read:users"],
    inject: [
      { field: "connection_id", value: (connection: Connection) => connection.connectionId },
    ],
  }),
);
