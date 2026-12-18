import type * as ecrpublic from "@distilled.cloud/aws/ecr-public";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";

/** Request for {@link DescribeEntitledImageTags}. */
export interface DescribeEntitledImageTagsRequest
  extends ecrpublic.DescribeEntitledImageTagsRequest {}

/**
 * Runtime binding for `ecr-public:DescribeEntitledImageTags`.
 *
 * Reads the image tags of another publisher's premium repository that the
 * account is entitled to through an AWS Marketplace purchase. Without an
 * entitlement the call fails with `EntitlementNotFoundException`.
 * Provide the implementation with
 * `Effect.provide(AWS.ECRPublic.DescribeEntitledImageTagsHttp)`.
 *
 * ### Entitlements
 * **Example:** List The Tags Of An Entitled Repository
 * ```typescript
 * // init — account-level binding takes no resource
 * const describeEntitledImageTags = yield* AWS.ECRPublic.DescribeEntitledImageTags();
 *
 * // runtime
 * const result = yield* describeEntitledImageTags({
 *   registryAlias: "acme",
 *   repositoryName: "postgres-pro",
 * });
 * const tags = result.imageTagDetails.map((t) => t.imageTag);
 * ```
 *
 * @binding
 */
export interface DescribeEntitledImageTags extends Binding.Service<
  DescribeEntitledImageTags,
  "AWS.ECRPublic.DescribeEntitledImageTags",
  () => Effect.Effect<
    (
      request: DescribeEntitledImageTagsRequest,
    ) => Effect.Effect<
      ecrpublic.DescribeEntitledImageTagsResponse,
      ecrpublic.DescribeEntitledImageTagsError
    >
  >
> {}

export const DescribeEntitledImageTags = Binding.Service<DescribeEntitledImageTags>(
  "AWS.ECRPublic.DescribeEntitledImageTags",
);
