import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { GetJobErrors } from "./GetJobErrors.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link GetJobErrors} over the Management API (`GET /jobs/{id}/errors`), with
 * the host's own Machine to Machine application.
 */
export const GetJobErrorsHttp = Layer.effect(
  GetJobErrors,
  makeOperationHttpBinding({
    tag: "Auth0.GetJobErrors",
    operation: auth0.getErrors,
    scopes: ["create:users"],
  }),
);
