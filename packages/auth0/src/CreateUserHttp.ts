import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import type { Connection } from "./Connection.ts";
import { CreateUser } from "./CreateUser.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link CreateUser} over the Management API (`POST /users`), with
 * the host's own Machine to Machine application.
 */
export const CreateUserHttp = Layer.effect(
  CreateUser,
  makeOperationHttpBinding({
    tag: "Auth0.CreateUser",
    operation: auth0.createUser,
    scopes: ["create:users"],
    inject: [{ field: "connection", value: (connection: Connection) => connection.name }],
    enableOnBound: true,
  }),
);
