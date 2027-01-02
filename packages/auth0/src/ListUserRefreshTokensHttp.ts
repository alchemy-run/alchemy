import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListUserRefreshTokens } from "./ListUserRefreshTokens.ts";

/**
 * {@link ListUserRefreshTokens} over the Management API (`GET /users/{user_id}/refresh-tokens`), with
 * the host's own Machine to Machine application.
 */
export const ListUserRefreshTokensHttp = Layer.effect(
  ListUserRefreshTokens,
  makeOperationHttpBinding({
    tag: "Auth0.ListUserRefreshTokens",
    operation: auth0.getRefreshTokensForUser,
    scopes: ["read:refresh_tokens"],
  }),
);
