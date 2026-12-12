import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Flow } from "./Flow.ts";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link DeleteFlowExecution}. */
export type DeleteFlowExecutionClient = OperationClient<
  typeof auth0.deleteFlowsExecution,
  "flow_id"
>;

/**
 * Delete a flow execution.
 *
 * Bind it to the flow; the returned client fills `flow_id` with the flow's
 * ID and takes the rest of the request.
 *
 * The host gets its own Machine to Machine application with the
 * `delete:flows_executions` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `DELETE /flows/{flow_id}/executions/{execution_id}`. The request and
 * response are the Management API's, as `@distilled.cloud/auth0` types them
 * (`DeleteFlowsExecutionRequest`).
 *
 * ### Delete flow execution
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const deleteFlowExecution = yield* Auth0.DeleteFlowExecution(MyFlow);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* deleteFlowExecution({ execution_id: "…" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.DeleteFlowExecutionHttp));
 * ```
 *
 * @binding
 * @product Forms
 */
export interface DeleteFlowExecution extends Binding.Service<
  DeleteFlowExecution,
  "Auth0.DeleteFlowExecution",
  (flow: Flow) => Effect.Effect<DeleteFlowExecutionClient>
> {}

export const DeleteFlowExecution = Binding.Service<DeleteFlowExecution>(
  "Auth0.DeleteFlowExecution",
);
