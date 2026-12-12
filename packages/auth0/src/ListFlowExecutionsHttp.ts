import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import type { Flow } from "./Flow.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListFlowExecutions } from "./ListFlowExecutions.ts";

/**
 * {@link ListFlowExecutions} over the Management API (`GET /flows/{flow_id}/executions`), with
 * the host's own Machine to Machine application.
 */
export const ListFlowExecutionsHttp = Layer.effect(
  ListFlowExecutions,
  makeOperationHttpBinding({
    tag: "Auth0.ListFlowExecutions",
    operation: auth0.getFlowsExecutions,
    scopes: ["read:flows_executions"],
    inject: [{ field: "flow_id", value: (flow: Flow) => flow.flowId }],
  }),
);
