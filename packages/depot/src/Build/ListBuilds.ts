import type * as Api from "@distilled.cloud/depot/builds";
import * as Binding from "alchemy/Binding";
import type { Output } from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";

export type ListBuildsRequest = Omit<Api.ListBuildsRequest, "projectId">;

export interface ListBuilds extends Binding.Service<
  ListBuilds,
  "Depot.Build.ListBuilds",
  (
    projectId: string | Output<string, RuntimeContext>,
  ) => Effect.Effect<
    (
      request: ListBuildsRequest,
    ) => Effect.Effect<Api.ListBuildsResponse, Api.ListBuildsError, RuntimeContext>,
    never,
    RuntimeContext
  >
> {}

/**
 * List a page of builds for a Depot project.
 * Provide `ListBuildsHttp` with credentials scoped to the target where Depot supports it.
 *
 * ### Calling Depot
 * **Example:** List a page of builds for a Depot project
 * ```typescript
 * const listBuilds = yield* Depot.Build.ListBuilds(project.projectId);
 * const { builds } = yield* listBuilds({ pageSize: 20 });
 * ```
 *
 * @binding
 * @product Container Builds
 */
export const ListBuilds = Binding.Service<ListBuilds>("Depot.Build.ListBuilds");
