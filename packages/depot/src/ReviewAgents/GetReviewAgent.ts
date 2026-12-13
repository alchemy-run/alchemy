import type * as Api from "@distilled.cloud/depot/review-agents";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";

export interface GetReviewAgent extends Binding.Service<
  GetReviewAgent,
  "Depot.ReviewAgents.GetReviewAgent",
  (
    agentId: string,
  ) => Effect.Effect<
    () => Effect.Effect<Api.GetReviewAgentResponse, Api.GetReviewAgentError, RuntimeContext>
  >
> {}

/**
 * Get the configuration of a Depot Review Agent by ID.
 * Provide `GetReviewAgentHttp` with credentials scoped to the target where Depot supports it.
 *
 * ### Calling Depot
 * **Example:** Get the configuration of a Depot Review Agent by ID
 * ```typescript
 * const getReviewAgent = yield* Depot.ReviewAgents.GetReviewAgent(agentId);
 * const { agent } = yield* getReviewAgent();
 * ```
 *
 * @binding
 * @product Review Agents
 */
export const GetReviewAgent = Binding.Service<GetReviewAgent>("Depot.ReviewAgents.GetReviewAgent");
