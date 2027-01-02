import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import type { Connection } from "./Connection.ts";
import { DeleteConnectionUserByEmail } from "./DeleteConnectionUserByEmail.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link DeleteConnectionUserByEmail} over the Management API (`DELETE /connections/{id}/users`), with
 * the host's own Machine to Machine application.
 */
export const DeleteConnectionUserByEmailHttp = Layer.effect(
  DeleteConnectionUserByEmail,
  makeOperationHttpBinding({
    tag: "Auth0.DeleteConnectionUserByEmail",
    operation: auth0.deleteUsersByEmail,
    scopes: ["delete:users"],
    inject: [{ field: "id", value: (connection: Connection) => connection.connectionId }],
  }),
);
