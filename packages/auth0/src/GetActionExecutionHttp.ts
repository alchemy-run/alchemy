import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { GetActionExecution } from "./GetActionExecution.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link GetActionExecution} over the Management API (`GET /actions/executions/{id}`), with
 * the host's own Machine to Machine application.
 */
export const GetActionExecutionHttp = Layer.effect(
  GetActionExecution,
  makeOperationHttpBinding({
    tag: "Auth0.GetActionExecution",
    operation: auth0.getExecution,
    scopes: ["read:actions"],
  }),
);
