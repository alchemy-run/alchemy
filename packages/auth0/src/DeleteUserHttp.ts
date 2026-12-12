import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { DeleteUser } from "./DeleteUser.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link DeleteUser} over the Management API (`DELETE /users/{id}`), with
 * the host's own Machine to Machine application.
 */
export const DeleteUserHttp = Layer.effect(
  DeleteUser,
  makeOperationHttpBinding({
    tag: "Auth0.DeleteUser",
    operation: auth0.deleteUser,
    scopes: ["delete:users"],
  }),
);
