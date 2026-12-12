import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { UpdateRefreshToken } from "./UpdateRefreshToken.ts";

/**
 * {@link UpdateRefreshToken} over the Management API (`PATCH /refresh-tokens/{id}`), with
 * the host's own Machine to Machine application.
 */
export const UpdateRefreshTokenHttp = Layer.effect(
  UpdateRefreshToken,
  makeOperationHttpBinding({
    tag: "Auth0.UpdateRefreshToken",
    operation: auth0.updateRefreshToken,
    scopes: ["update:refresh_tokens"],
  }),
);
