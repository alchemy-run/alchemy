import type * as ecrpublic from "@distilled.cloud/aws/ecr-public";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";

/** Request for {@link DescribeEntitledRepositories}. */
export interface DescribeEntitledRepositoriesRequest
  extends ecrpublic.DescribeEntitledRepositoriesRequest {}

/**
 * Runtime binding for `ecr-public:DescribeEntitledRepositories`.
 *
 * Lists the premium repositories the account is entitled to through its active
 * AWS Marketplace purchases. Amazon ECR looks the purchases up in AWS
 * Marketplace with the caller's own permissions, so the binding grants
 * `aws-marketplace:SearchAgreements` and `aws-marketplace:ViewSubscriptions`
 * as well.
 * Provide the implementation with
 * `Effect.provide(AWS.ECRPublic.DescribeEntitledRepositoriesHttp)`.
 *
 * ### Entitlements
 * **Example:** List Entitled Repositories
 * ```typescript
 * // init — account-level binding takes no resource
 * const describeEntitledRepositories = yield* AWS.ECRPublic.DescribeEntitledRepositories();
 *
 * // runtime
 * const result = yield* describeEntitledRepositories();
 * const uris = result.repositories.map((r) => r.repositoryUri);
 * ```
 *
 * @binding
 */
export interface DescribeEntitledRepositories extends Binding.Service<
  DescribeEntitledRepositories,
  "AWS.ECRPublic.DescribeEntitledRepositories",
  () => Effect.Effect<
    (
      request?: DescribeEntitledRepositoriesRequest,
    ) => Effect.Effect<
      ecrpublic.DescribeEntitledRepositoriesResponse,
      ecrpublic.DescribeEntitledRepositoriesError
    >
  >
> {}

export const DescribeEntitledRepositories = Binding.Service<DescribeEntitledRepositories>(
  "AWS.ECRPublic.DescribeEntitledRepositories",
);
