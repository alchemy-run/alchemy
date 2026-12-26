import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { DeleteSession } from "./DeleteSession.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link DeleteSession} over the Management API (`DELETE /sessions/{id}`), with
 * the host's own Machine to Machine application.
 */
export const DeleteSessionHttp = Layer.effect(
  DeleteSession,
  makeOperationHttpBinding({
    tag: "Auth0.DeleteSession",
    operation: auth0.deleteSession,
    scopes: ["delete:sessions"],
  }),
);
