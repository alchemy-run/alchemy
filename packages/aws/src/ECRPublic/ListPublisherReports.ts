import type * as ecrpublic from "@distilled.cloud/aws/ecr-public";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";

/** Request for {@link ListPublisherReports}. */
export interface ListPublisherReportsRequest extends ecrpublic.ListPublisherReportsRequest {}

/**
 * Runtime binding for `ecr-public:ListPublisherReports`.
 *
 * Lists the publisher reports created for the account's public registry in
 * the last 365 days. A report covers the images in the registry's premium
 * repositories and in free repositories associated with one.
 * Provide the implementation with
 * `Effect.provide(AWS.ECRPublic.ListPublisherReportsHttp)`.
 *
 * ### Publisher Reports
 * **Example:** List Monthly Summary Reports
 * ```typescript
 * // init — registry-level binding takes no resource
 * const listPublisherReports = yield* AWS.ECRPublic.ListPublisherReports();
 *
 * // runtime
 * const result = yield* listPublisherReports({
 *   reportType: "SUMMARY",
 *   granularity: "MONTHLY",
 * });
 * const reportIds = result.reports.map((r) => r.reportId);
 * ```
 *
 * @binding
 */
export interface ListPublisherReports extends Binding.Service<
  ListPublisherReports,
  "AWS.ECRPublic.ListPublisherReports",
  () => Effect.Effect<
    (
      request?: ListPublisherReportsRequest,
    ) => Effect.Effect<ecrpublic.ListPublisherReportsResponse, ecrpublic.ListPublisherReportsError>
  >
> {}

export const ListPublisherReports = Binding.Service<ListPublisherReports>(
  "AWS.ECRPublic.ListPublisherReports",
);
