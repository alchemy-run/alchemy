import type * as Api from "@distilled.cloud/depot/registry";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";

export type ListImagesRequest = Omit<Api.ListImagesRequest, "repository">;

export interface ListImages extends Binding.Service<
  ListImages,
  "Depot.Registry.ListImages",
  (
    repository: string,
  ) => Effect.Effect<
    (
      request: ListImagesRequest,
    ) => Effect.Effect<Api.ListImagesResponse, Api.ListImagesError, RuntimeContext>
  >
> {}

/**
 * List a page of OCI images in a Depot Registry repository.
 * Provide `ListImagesHttp` with credentials scoped to the target where Depot supports it.
 *
 * ### Calling Depot
 * **Example:** List a page of OCI images in a Depot Registry repository
 * ```typescript
 * const listImages = yield* Depot.Registry.ListImages(images.repository);
 * const page = yield* listImages({ pageSize: 25 });
 * ```
 *
 * @binding
 * @product Registry
 */
export const ListImages = Binding.Service<ListImages>("Depot.Registry.ListImages");
