import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { UpdateUser } from "./UpdateUser.ts";

/**
 * {@link UpdateUser} over the Management API (`PATCH /users/{id}`), with
 * the host's own Machine to Machine application.
 */
export const UpdateUserHttp = Layer.effect(
  UpdateUser,
  makeOperationHttpBinding({
    tag: "Auth0.UpdateUser",
    operation: auth0.updateUser,
    scopes: ["update:users_app_metadata"],
  }),
);
