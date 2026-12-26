import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { RevokeUserAccess } from "./RevokeUserAccess.ts";

/**
 * {@link RevokeUserAccess} over the Management API (`POST /users/{id}/revoke-access`), with
 * the host's own Machine to Machine application.
 */
export const RevokeUserAccessHttp = Layer.effect(
  RevokeUserAccess,
  makeOperationHttpBinding({
    tag: "Auth0.RevokeUserAccess",
    operation: auth0.revokeUserAccess,
    scopes: ["delete:sessions", "delete:refresh_tokens"],
  }),
);
