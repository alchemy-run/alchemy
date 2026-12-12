import * as auth0 from "@distilled.cloud/auth0/unstable/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListRefreshTokens } from "./ListRefreshTokens.ts";

/**
 * {@link ListRefreshTokens} over the Management API (`GET /refresh-tokens`), with
 * the host's own Machine to Machine application.
 */
export const ListRefreshTokensHttp = Layer.effect(
  ListRefreshTokens,
  makeOperationHttpBinding({
    tag: "Auth0.ListRefreshTokens",
    operation: auth0.getRefreshTokens,
    scopes: ["read:refresh_tokens"],
  }),
);
