import type * as Api from "@distilled.cloud/depot/ci";
import * as Binding from "alchemy/Binding";
import type { Output } from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";

export type DispatchWorkflowRequest = Omit<
  Api.DispatchWorkflowRequest,
  "repo" | "orgId" | "workflow"
> & {
  /** Path of the workflow to dispatch. */
  workflow: string;
};

export interface DispatchWorkflow extends Binding.Service<
  DispatchWorkflow,
  "Depot.CI.DispatchWorkflow",
  (
    repository: string | Output<string, RuntimeContext>,
  ) => Effect.Effect<
    (
      request: DispatchWorkflowRequest,
    ) => Effect.Effect<Api.DispatchWorkflowResponse, Api.DispatchWorkflowError, RuntimeContext>,
    never,
    RuntimeContext
  >
> {}

/**
 * Dispatch a Depot CI workflow in a connected GitHub repository. Provide
 * `DispatchWorkflowHttp` with an organization token configured in the host's
 * secret store. Depot's container build OIDC identities authorize build projects.
 *
 * ### Dispatching workflows
 * **Example:** Run a release workflow for a connected repository
 * ```typescript
 * const dispatch = yield* Depot.CI.DispatchWorkflow("my-org/app");
 * const run = yield* dispatch({ workflow: ".depot/workflows/release.yml", ref: "main" });
 * ```
 *
 * @binding
 * @product CI
 */
export const DispatchWorkflow = Binding.Service<DispatchWorkflow>("Depot.CI.DispatchWorkflow");
