import type * as ecrpublic from "@distilled.cloud/aws/ecr-public";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { PremiumRepository } from "./PremiumRepository.ts";

/** Request for {@link SetImageStatus} — `repositoryName` and `repositoryType` are injected. */
export interface SetImageStatusRequest extends Omit<
  ecrpublic.SetImageStatusRequest,
  "repositoryName" | "repositoryType"
> {}

/**
 * Runtime binding for `ecr-public:SetImageStatus`.
 *
 * Marks an image in the bound {@link PremiumRepository} `ACTIVE` or
 * `DEPRECATED`. Amazon ECR deletes a deprecated image once its deprecation
 * period ends. The repository must have left the `DRAFT` state.
 * Provide the implementation with
 * `Effect.provide(AWS.ECRPublic.SetImageStatusHttp)`.
 *
 * ### Image Lifecycle
 * **Example:** Deprecate An Image
 * ```typescript
 * // init
 * const setImageStatus = yield* AWS.ECRPublic.SetImageStatus(repository);
 *
 * // runtime
 * const result = yield* setImageStatus({
 *   imageId: { imageTag: "16.1" },
 *   status: "DEPRECATED",
 *   deprecationPeriodDays: 30,
 * });
 * const deletedAt = result.scheduledDeletionAt;
 * ```
 *
 * @binding
 */
export interface SetImageStatus extends Binding.Service<
  SetImageStatus,
  "AWS.ECRPublic.SetImageStatus",
  <R extends PremiumRepository>(
    repository: R,
  ) => Effect.Effect<
    (
      request: SetImageStatusRequest,
    ) => Effect.Effect<ecrpublic.SetImageStatusResponse, ecrpublic.SetImageStatusError>
  >
> {}

export const SetImageStatus = Binding.Service<SetImageStatus>("AWS.ECRPublic.SetImageStatus");
