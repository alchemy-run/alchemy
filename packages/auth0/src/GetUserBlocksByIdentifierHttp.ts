import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { GetUserBlocksByIdentifier } from "./GetUserBlocksByIdentifier.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link GetUserBlocksByIdentifier} over the Management API (`GET /user-blocks`), with
 * the host's own Machine to Machine application.
 */
export const GetUserBlocksByIdentifierHttp = Layer.effect(
  GetUserBlocksByIdentifier,
  makeOperationHttpBinding({
    tag: "Auth0.GetUserBlocksByIdentifier",
    operation: auth0.getUserBlocks,
    scopes: ["read:users"],
  }),
);
