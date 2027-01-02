import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { DeleteUserRefreshTokens } from "./DeleteUserRefreshTokens.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link DeleteUserRefreshTokens} over the Management API (`DELETE /users/{user_id}/refresh-tokens`), with
 * the host's own Machine to Machine application.
 */
export const DeleteUserRefreshTokensHttp = Layer.effect(
  DeleteUserRefreshTokens,
  makeOperationHttpBinding({
    tag: "Auth0.DeleteUserRefreshTokens",
    operation: auth0.deleteRefreshTokensForUser,
    scopes: ["delete:refresh_tokens"],
  }),
);
