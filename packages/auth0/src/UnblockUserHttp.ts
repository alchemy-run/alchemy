import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { UnblockUser } from "./UnblockUser.ts";

/**
 * {@link UnblockUser} over the Management API (`DELETE /user-blocks/{id}`), with
 * the host's own Machine to Machine application.
 */
export const UnblockUserHttp = Layer.effect(
  UnblockUser,
  makeOperationHttpBinding({
    tag: "Auth0.UnblockUser",
    operation: auth0.deleteUserBlock,
    scopes: ["update:users"],
  }),
);
