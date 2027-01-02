import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Flow } from "./Flow.ts";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ListFlowExecutions}. */
export type ListFlowExecutionsClient = OperationClient<typeof auth0.getFlowsExecutions, "flow_id">;

/**
 * Get flow executions.
 *
 * Bind it to the flow; the returned client fills `flow_id` with the flow's
 * ID and takes the rest of the request. The client also has `.pages` and
 * `.items`, which stream every page of the result as it is read.
 *
 * The host gets its own Machine to Machine application with the
 * `read:flows_executions` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `GET /flows/{flow_id}/executions`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`GetFlowsExecutionsRequest`).
 *
 * ### List flow executions
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listFlowExecutions = yield* Auth0.ListFlowExecutions(MyFlow);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listFlowExecutions();
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListFlowExecutionsHttp));
 * ```
 *
 * @binding
 * @product Forms
 */
export interface ListFlowExecutions extends Binding.Service<
  ListFlowExecutions,
  "Auth0.ListFlowExecutions",
  (flow: Flow) => Effect.Effect<ListFlowExecutionsClient>
> {}

export const ListFlowExecutions = Binding.Service<ListFlowExecutions>("Auth0.ListFlowExecutions");
