import type * as ecrpublic from "@distilled.cloud/aws/ecr-public";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { PremiumRepository } from "./PremiumRepository.ts";

/** Request for {@link GetPremiumRepositoryCatalogData} — `repositoryName` is injected. */
export interface GetPremiumRepositoryCatalogDataRequest extends Omit<
  ecrpublic.GetPremiumRepositoryCatalogDataRequest,
  "repositoryName"
> {}

/**
 * Runtime binding for `ecr-public:GetPremiumRepositoryCatalogData`.
 *
 * Reads the gallery catalog metadata (description, architectures, badges,
 * about / usage markdown) of the bound {@link PremiumRepository}.
 * Provide the implementation with
 * `Effect.provide(AWS.ECRPublic.GetPremiumRepositoryCatalogDataHttp)`.
 *
 * ### Catalog Metadata
 * **Example:** Read A Premium Repository's Gallery Metadata
 * ```typescript
 * // init
 * const getCatalogData = yield* AWS.ECRPublic.GetPremiumRepositoryCatalogData(repository);
 *
 * // runtime
 * const result = yield* getCatalogData();
 * const badges = result.catalogData?.badges ?? [];
 * ```
 *
 * @binding
 */
export interface GetPremiumRepositoryCatalogData extends Binding.Service<
  GetPremiumRepositoryCatalogData,
  "AWS.ECRPublic.GetPremiumRepositoryCatalogData",
  <R extends PremiumRepository>(
    repository: R,
  ) => Effect.Effect<
    (
      request?: GetPremiumRepositoryCatalogDataRequest,
    ) => Effect.Effect<
      ecrpublic.GetPremiumRepositoryCatalogDataResponse,
      ecrpublic.GetPremiumRepositoryCatalogDataError
    >
  >
> {}

export const GetPremiumRepositoryCatalogData = Binding.Service<GetPremiumRepositoryCatalogData>(
  "AWS.ECRPublic.GetPremiumRepositoryCatalogData",
);
