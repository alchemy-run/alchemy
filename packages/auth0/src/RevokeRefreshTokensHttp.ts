import * as auth0 from "@distilled.cloud/auth0/unstable/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { RevokeRefreshTokens } from "./RevokeRefreshTokens.ts";

/**
 * {@link RevokeRefreshTokens} over the Management API (`POST /refresh-tokens/revoke`), with
 * the host's own Machine to Machine application.
 */
export const RevokeRefreshTokensHttp = Layer.effect(
  RevokeRefreshTokens,
  makeOperationHttpBinding({
    tag: "Auth0.RevokeRefreshTokens",
    operation: auth0.revokeRefreshTokens,
    scopes: ["delete:refresh_tokens"],
  }),
);
