import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { GetJob } from "./GetJob.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link GetJob} over the Management API (`GET /jobs/{id}`), with
 * the host's own Machine to Machine application.
 */
export const GetJobHttp = Layer.effect(
  GetJob,
  makeOperationHttpBinding({
    tag: "Auth0.GetJob",
    operation: auth0.getJob,
    scopes: ["create:users"],
  }),
);
