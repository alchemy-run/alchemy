import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { GetRefreshToken } from "./GetRefreshToken.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link GetRefreshToken} over the Management API (`GET /refresh-tokens/{id}`), with
 * the host's own Machine to Machine application.
 */
export const GetRefreshTokenHttp = Layer.effect(
  GetRefreshToken,
  makeOperationHttpBinding({
    tag: "Auth0.GetRefreshToken",
    operation: auth0.getRefreshToken,
    scopes: ["read:refresh_tokens"],
  }),
);
