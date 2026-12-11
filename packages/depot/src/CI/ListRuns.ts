import type * as Api from "@distilled.cloud/depot/ci";
import * as Binding from "alchemy/Binding";
import type { Output } from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";

export type ListRunsRequest = Omit<Api.ListRunsRequest, "repo">;

export interface ListRuns extends Binding.Service<
  ListRuns,
  "Depot.CI.ListRuns",
  (
    repository: string | Output<string, RuntimeContext>,
  ) => Effect.Effect<
    (
      request: ListRunsRequest,
    ) => Effect.Effect<Api.ListRunsResponse, Api.ListRunsError, RuntimeContext>,
    never,
    RuntimeContext
  >
> {}

/**
 * List a page of Depot CI runs for a connected repository.
 * Provide `ListRunsHttp` with credentials scoped to the target where Depot supports it.
 *
 * ### Calling Depot
 * **Example:** List a page of Depot CI runs for a connected repository
 * ```typescript
 * const listRuns = yield* Depot.CI.ListRuns("my-org/app");
 * const { runs } = yield* listRuns({ status: ["running"] });
 * ```
 *
 * @binding
 * @product CI
 */
export const ListRuns = Binding.Service<ListRuns>("Depot.CI.ListRuns");
