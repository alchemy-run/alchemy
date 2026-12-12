import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { UnblockUserByIdentifier } from "./UnblockUserByIdentifier.ts";

/**
 * {@link UnblockUserByIdentifier} over the Management API (`DELETE /user-blocks`), with
 * the host's own Machine to Machine application.
 */
export const UnblockUserByIdentifierHttp = Layer.effect(
  UnblockUserByIdentifier,
  makeOperationHttpBinding({
    tag: "Auth0.UnblockUserByIdentifier",
    operation: auth0.deleteUserBlocks,
    scopes: ["update:users"],
  }),
);
