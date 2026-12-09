import * as bda from "@distilled.cloud/aws/bedrock-data-automation";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as AWSBindings from "../AWSBindings.ts";
import { makeBdaLibraryHttpBinding } from "./BindingHttp.ts";
import type { DataAutomationLibrary } from "./DataAutomationLibrary.ts";

/**
 * `ListDataAutomationLibraryIngestionJobs` request with `libraryArn`
 * injected from the bound {@link DataAutomationLibrary}.
 */
export interface ListDataAutomationLibraryIngestionJobsRequest extends Omit<
  bda.ListDataAutomationLibraryIngestionJobsRequest,
  "libraryArn"
> {}

/**
 * Runtime binding for the `ListDataAutomationLibraryIngestionJobs` operation
 * (IAM action `bedrock:ListDataAutomationLibraryIngestionJobs` on the
 * library ARN) — page through the bound library's ingestion jobs from a
 * deployed Function.
 *
 * Provide the implementation with
 * `Effect.provide(AWS.BedrockDataAutomation.ListDataAutomationLibraryIngestionJobsHttp)`.
 * ### Library Ingestion
 * **Example:** List Recent Ingestion Jobs
 * ```typescript
 * // deploy time — bind the library
 * const listJobs =
 *   yield* AWS.BedrockDataAutomation.ListDataAutomationLibraryIngestionJobs(library);
 *
 * // runtime — first page of jobs
 * const { jobs } = yield* listJobs({ maxResults: 25 });
 * ```
 *
 * @binding
 */
export interface ListDataAutomationLibraryIngestionJobs extends Binding.Service<
  ListDataAutomationLibraryIngestionJobs,
  "AWS.BedrockDataAutomation.ListDataAutomationLibraryIngestionJobs",
  (
    library: DataAutomationLibrary,
  ) => Effect.Effect<
    (
      request: ListDataAutomationLibraryIngestionJobsRequest,
    ) => Effect.Effect<
      bda.ListDataAutomationLibraryIngestionJobsResponse,
      bda.ListDataAutomationLibraryIngestionJobsError
    >
  >
> {}
export const ListDataAutomationLibraryIngestionJobs =
  Binding.Service<ListDataAutomationLibraryIngestionJobs>(
    "AWS.BedrockDataAutomation.ListDataAutomationLibraryIngestionJobs",
  );

export const ListDataAutomationLibraryIngestionJobsHttp = Layer.effect(
  ListDataAutomationLibraryIngestionJobs,
  makeBdaLibraryHttpBinding({
    tag: "AWS.BedrockDataAutomation.ListDataAutomationLibraryIngestionJobs",
    operation: bda.listDataAutomationLibraryIngestionJobs,
    actions: ["bedrock:ListDataAutomationLibraryIngestionJobs"],
    // The action authorizes against the ingestion-job resource (minted at
    // runtime), not the library ARN.
    additionalResources: [
      AWSBindings.partitionArn("bedrock:*:*:data-automation-library-ingestion-job/*"),
    ],
  }),
);
