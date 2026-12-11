import type * as Api from "@distilled.cloud/depot/github-actions";
import * as Binding from "alchemy/Binding";
import type { Output } from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";

export type GetJobRequest = Omit<Api.GetGithubActionsJobRequest, "repository">;

export interface GetJob extends Binding.Service<
  GetJob,
  "Depot.GitHubActions.GetJob",
  (
    repository: string | Output<string, RuntimeContext>,
  ) => Effect.Effect<
    (
      request: GetJobRequest,
    ) => Effect.Effect<
      Api.GetGithubActionsJobResponse,
      Api.GetGithubActionsJobError,
      RuntimeContext
    >,
    never,
    RuntimeContext
  >
> {}

/**
 * Get a Depot-managed GitHub Actions job for a connected repository.
 * Provide `GetJobHttp` with credentials scoped to the target where Depot supports it.
 *
 * ### Calling Depot
 * **Example:** Get a Depot-managed GitHub Actions job for a connected repository
 * ```typescript
 * const getJob = yield* Depot.GitHubActions.GetJob("my-org/app");
 * const job = yield* getJob({ jobId: "123456789" });
 * ```
 *
 * @binding
 * @product GitHub Actions
 */
export const GetJob = Binding.Service<GetJob>("Depot.GitHubActions.GetJob");
