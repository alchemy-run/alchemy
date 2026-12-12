import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { DeleteFlowExecution } from "./DeleteFlowExecution.ts";
import type { Flow } from "./Flow.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link DeleteFlowExecution} over the Management API (`DELETE /flows/{flow_id}/executions/{execution_id}`), with
 * the host's own Machine to Machine application.
 */
export const DeleteFlowExecutionHttp = Layer.effect(
  DeleteFlowExecution,
  makeOperationHttpBinding({
    tag: "Auth0.DeleteFlowExecution",
    operation: auth0.deleteFlowsExecution,
    scopes: ["delete:flows_executions"],
    inject: [{ field: "flow_id", value: (flow: Flow) => flow.flowId }],
  }),
);
