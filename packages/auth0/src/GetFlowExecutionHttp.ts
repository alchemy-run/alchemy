import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import type { Flow } from "./Flow.ts";
import { GetFlowExecution } from "./GetFlowExecution.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link GetFlowExecution} over the Management API (`GET /flows/{flow_id}/executions/{execution_id}`), with
 * the host's own Machine to Machine application.
 */
export const GetFlowExecutionHttp = Layer.effect(
  GetFlowExecution,
  makeOperationHttpBinding({
    tag: "Auth0.GetFlowExecution",
    operation: auth0.getFlowsExecution,
    scopes: ["read:flows_executions"],
    inject: [{ field: "flow_id", value: (flow: Flow) => flow.flowId }],
  }),
);
