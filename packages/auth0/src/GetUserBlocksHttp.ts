import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { GetUserBlocks } from "./GetUserBlocks.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link GetUserBlocks} over the Management API (`GET /user-blocks/{id}`), with
 * the host's own Machine to Machine application.
 */
export const GetUserBlocksHttp = Layer.effect(
  GetUserBlocks,
  makeOperationHttpBinding({
    tag: "Auth0.GetUserBlocks",
    operation: auth0.getUserBlock,
    scopes: ["read:users"],
  }),
);
