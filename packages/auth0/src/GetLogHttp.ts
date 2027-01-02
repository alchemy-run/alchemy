import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { GetLog } from "./GetLog.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link GetLog} over the Management API (`GET /logs/{id}`), with
 * the host's own Machine to Machine application.
 */
export const GetLogHttp = Layer.effect(
  GetLog,
  makeOperationHttpBinding({
    tag: "Auth0.GetLog",
    operation: auth0.getLog,
    scopes: ["read:logs"],
  }),
);
