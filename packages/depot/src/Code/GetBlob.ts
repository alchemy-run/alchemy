import type * as Api from "@distilled.cloud/depot/code";
import * as Binding from "alchemy/Binding";
import type { Output } from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";

export type GetBlobRequest = Omit<Api.GetBlobRequest, "repositoryId">;

export interface GetBlob extends Binding.Service<
  GetBlob,
  "Depot.Code.GetBlob",
  (
    repositoryId: string | Output<string, RuntimeContext>,
  ) => Effect.Effect<
    (
      request: GetBlobRequest,
    ) => Effect.Effect<Api.GetBlobResponse, Api.GetBlobError, RuntimeContext>,
    never,
    RuntimeContext
  >
> {}

/**
 * Read a byte range of a Git blob from a Depot Code repository. Depot returns
 * the content as base64.
 * Provide `GetBlobHttp` with credentials scoped to the target where Depot supports it.
 *
 * ### Calling Depot
 * **Example:** Read a byte range of a Git blob from a Depot Code repository
 * ```typescript
 * const getBlob = yield* Depot.Code.GetBlob(repo.repositoryId);
 * const { content } = yield* getBlob({ blobOid });
 * ```
 *
 * @binding
 * @product Code
 */
export const GetBlob = Binding.Service<GetBlob>("Depot.Code.GetBlob");
