import type * as ecrpublic from "@distilled.cloud/aws/ecr-public";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { PremiumRepository } from "./PremiumRepository.ts";

/** Request for {@link DescribeImageScanFindings} — `repositoryName` and `repositoryType` are injected. */
export interface DescribeImageScanFindingsRequest extends Omit<
  ecrpublic.DescribeImageScanFindingsRequest,
  "repositoryName" | "repositoryType"
> {}

/**
 * Runtime binding for `ecr-public:DescribeImageScanFindings`.
 *
 * Reads the scan status and vulnerability findings of an image in the bound
 * {@link PremiumRepository}. Images in premium repositories are scanned when
 * they are pushed and rescanned as new vulnerabilities are published.
 * Provide the implementation with
 * `Effect.provide(AWS.ECRPublic.DescribeImageScanFindingsHttp)`.
 *
 * ### Image Scanning
 * **Example:** Count Critical Findings
 * ```typescript
 * // init
 * const describeImageScanFindings = yield* AWS.ECRPublic.DescribeImageScanFindings(repository);
 *
 * // runtime
 * const result = yield* describeImageScanFindings({ imageId: { imageTag: "17.2" } });
 * const critical = result.imageScanFindings?.findingSeverityCounts?.CRITICAL ?? 0;
 * ```
 *
 * @binding
 */
export interface DescribeImageScanFindings extends Binding.Service<
  DescribeImageScanFindings,
  "AWS.ECRPublic.DescribeImageScanFindings",
  <R extends PremiumRepository>(
    repository: R,
  ) => Effect.Effect<
    (
      request: DescribeImageScanFindingsRequest,
    ) => Effect.Effect<
      ecrpublic.DescribeImageScanFindingsResponse,
      ecrpublic.DescribeImageScanFindingsError
    >
  >
> {}

export const DescribeImageScanFindings = Binding.Service<DescribeImageScanFindings>(
  "AWS.ECRPublic.DescribeImageScanFindings",
);
