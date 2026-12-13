import type * as Api from "@distilled.cloud/depot/ci";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";

export interface GetRunStatus extends Binding.Service<
  GetRunStatus,
  "Depot.CI.GetRunStatus",
  (
    runId: string,
  ) => Effect.Effect<
    () => Effect.Effect<Api.GetRunStatusResponse, Api.GetRunStatusError, RuntimeContext>
  >
> {}

/**
 * Get status and job attempts for a Depot CI run.
 * Provide `GetRunStatusHttp` with credentials scoped to the target where Depot supports it.
 *
 * ### Calling Depot
 * **Example:** Get status and job attempts for a Depot CI run
 * ```typescript
 * const getRunStatus = yield* Depot.CI.GetRunStatus(runId);
 * const status = yield* getRunStatus();
 * ```
 *
 * @binding
 * @product CI
 */
export const GetRunStatus = Binding.Service<GetRunStatus>("Depot.CI.GetRunStatus");
