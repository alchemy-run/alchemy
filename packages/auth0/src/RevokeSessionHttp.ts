import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { RevokeSession } from "./RevokeSession.ts";

/**
 * {@link RevokeSession} over the Management API (`POST /sessions/{id}/revoke`), with
 * the host's own Machine to Machine application.
 */
export const RevokeSessionHttp = Layer.effect(
  RevokeSession,
  makeOperationHttpBinding({
    tag: "Auth0.RevokeSession",
    operation: auth0.revokeSession,
    scopes: ["delete:sessions", "delete:refresh_tokens"],
  }),
);
