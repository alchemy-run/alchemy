import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { DeleteRefreshToken } from "./DeleteRefreshToken.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link DeleteRefreshToken} over the Management API (`DELETE /refresh-tokens/{id}`), with
 * the host's own Machine to Machine application.
 */
export const DeleteRefreshTokenHttp = Layer.effect(
  DeleteRefreshToken,
  makeOperationHttpBinding({
    tag: "Auth0.DeleteRefreshToken",
    operation: auth0.deleteRefreshToken,
    scopes: ["delete:refresh_tokens"],
  }),
);
