import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import type { Connection } from "./Connection.ts";
import { ImportUsers } from "./ImportUsers.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link ImportUsers} over the Management API (`POST /jobs/users-imports`), with
 * the host's own Machine to Machine application.
 */
export const ImportUsersHttp = Layer.effect(
  ImportUsers,
  makeOperationHttpBinding({
    tag: "Auth0.ImportUsers",
    operation: auth0.postUsersImports,
    scopes: ["create:users"],
    inject: [
      { field: "connection_id", value: (connection: Connection) => connection.connectionId },
    ],
  }),
);
