import type * as ecrpublic from "@distilled.cloud/aws/ecr-public";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";

/** Request for {@link DescribeEntitledImages}. */
export interface DescribeEntitledImagesRequest extends ecrpublic.DescribeEntitledImagesRequest {}

/**
 * Runtime binding for `ecr-public:DescribeEntitledImages`.
 *
 * Reads metadata about the images in another publisher's premium repository
 * that the account is entitled to through an AWS Marketplace purchase. The
 * repository is named by its publisher's registry alias and repository name;
 * without an entitlement the call fails with `EntitlementNotFoundException`.
 * Provide the implementation with
 * `Effect.provide(AWS.ECRPublic.DescribeEntitledImagesHttp)`.
 *
 * ### Entitlements
 * **Example:** List The Images Of An Entitled Repository
 * ```typescript
 * // init — account-level binding takes no resource
 * const describeEntitledImages = yield* AWS.ECRPublic.DescribeEntitledImages();
 *
 * // runtime
 * const result = yield* describeEntitledImages({
 *   registryAlias: "acme",
 *   repositoryName: "postgres-pro",
 * });
 * const active = result.imageDetails.filter((i) => i.imageStatus === "ACTIVE");
 * ```
 *
 * @binding
 */
export interface DescribeEntitledImages extends Binding.Service<
  DescribeEntitledImages,
  "AWS.ECRPublic.DescribeEntitledImages",
  () => Effect.Effect<
    (
      request: DescribeEntitledImagesRequest,
    ) => Effect.Effect<
      ecrpublic.DescribeEntitledImagesResponse,
      ecrpublic.DescribeEntitledImagesError
    >
  >
> {}

export const DescribeEntitledImages = Binding.Service<DescribeEntitledImages>(
  "AWS.ECRPublic.DescribeEntitledImages",
);
