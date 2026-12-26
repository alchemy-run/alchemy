import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { GetSession } from "./GetSession.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link GetSession} over the Management API (`GET /sessions/{id}`), with
 * the host's own Machine to Machine application.
 */
export const GetSessionHttp = Layer.effect(
  GetSession,
  makeOperationHttpBinding({
    tag: "Auth0.GetSession",
    operation: auth0.getSession,
    scopes: ["read:sessions"],
  }),
);
