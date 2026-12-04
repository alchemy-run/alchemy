import type * as ecrpublic from "@distilled.cloud/aws/ecr-public";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";

/** Request for {@link GetDownloadUrlForPublisherReport}. */
export interface GetDownloadUrlForPublisherReportRequest
  extends ecrpublic.GetDownloadUrlForPublisherReportRequest {}

/**
 * Runtime binding for `ecr-public:GetDownloadUrlForPublisherReport`.
 *
 * Returns a URL to download one of the account's publisher reports as a
 * compressed CSV file. Report IDs come from
 * `AWS.ECRPublic.ListPublisherReports`.
 * Provide the implementation with
 * `Effect.provide(AWS.ECRPublic.GetDownloadUrlForPublisherReportHttp)`.
 *
 * ### Publisher Reports
 * **Example:** Download A Report
 * ```typescript
 * // init — registry-level binding takes no resource
 * const getDownloadUrl = yield* AWS.ECRPublic.GetDownloadUrlForPublisherReport();
 *
 * // runtime
 * const { downloadUrl } = yield* getDownloadUrl({ reportId });
 * ```
 *
 * @binding
 */
export interface GetDownloadUrlForPublisherReport extends Binding.Service<
  GetDownloadUrlForPublisherReport,
  "AWS.ECRPublic.GetDownloadUrlForPublisherReport",
  () => Effect.Effect<
    (
      request: GetDownloadUrlForPublisherReportRequest,
    ) => Effect.Effect<
      ecrpublic.GetDownloadUrlForPublisherReportResponse,
      ecrpublic.GetDownloadUrlForPublisherReportError
    >
  >
> {}

export const GetDownloadUrlForPublisherReport = Binding.Service<GetDownloadUrlForPublisherReport>(
  "AWS.ECRPublic.GetDownloadUrlForPublisherReport",
);
