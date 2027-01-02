import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Flow } from "./Flow.ts";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link GetFlowExecution}. */
export type GetFlowExecutionClient = OperationClient<typeof auth0.getFlowsExecution, "flow_id">;

/**
 * Get a flow execution.
 *
 * Bind it to the flow; the returned client fills `flow_id` with the flow's
 * ID and takes the rest of the request.
 *
 * The host gets its own Machine to Machine application with the
 * `read:flows_executions` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `GET /flows/{flow_id}/executions/{execution_id}`. The request and
 * response are the Management API's, as `@distilled.cloud/auth0` types them
 * (`GetFlowsExecutionRequest`).
 *
 * ### Get flow execution
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const getFlowExecution = yield* Auth0.GetFlowExecution(MyFlow);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* getFlowExecution({ execution_id: "…" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.GetFlowExecutionHttp));
 * ```
 *
 * @binding
 * @product Forms
 */
export interface GetFlowExecution extends Binding.Service<
  GetFlowExecution,
  "Auth0.GetFlowExecution",
  (flow: Flow) => Effect.Effect<GetFlowExecutionClient>
> {}

export const GetFlowExecution = Binding.Service<GetFlowExecution>("Auth0.GetFlowExecution");
