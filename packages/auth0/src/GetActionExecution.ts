import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link GetActionExecution}. */
export type GetActionExecutionClient = OperationClient<typeof auth0.getExecution, never>;

/**
 * Get an execution. Retrieve information about a specific execution of a
 * trigger. Relevant execution IDs will be included in tenant logs generated
 * as part of that authentication flow. Executions will only be stored for 10
 * days after their creation.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `read:actions` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object.
 *
 * Calls `GET /actions/executions/{id}`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`GetExecutionRequest`).
 *
 * ### Get action execution
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const getActionExecution = yield* Auth0.GetActionExecution();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* getActionExecution({ id: "c5b35a3d-1f9a-4b3e-9e25-6c6f1d0b2a7e" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.GetActionExecutionHttp));
 * ```
 *
 * @binding
 * @product Actions
 */
export interface GetActionExecution extends Binding.Service<
  GetActionExecution,
  "Auth0.GetActionExecution",
  () => Effect.Effect<GetActionExecutionClient>
> {}

export const GetActionExecution = Binding.Service<GetActionExecution>("Auth0.GetActionExecution");
