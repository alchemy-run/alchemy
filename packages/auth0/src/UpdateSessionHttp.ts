import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { UpdateSession } from "./UpdateSession.ts";

/**
 * {@link UpdateSession} over the Management API (`PATCH /sessions/{id}`), with
 * the host's own Machine to Machine application.
 */
export const UpdateSessionHttp = Layer.effect(
  UpdateSession,
  makeOperationHttpBinding({
    tag: "Auth0.UpdateSession",
    operation: auth0.updateSession,
    scopes: ["update:sessions"],
  }),
);
