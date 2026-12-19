/**
 * Shared scaffolding for the bindings on the dataset: the grants, and the
 * client methods each `<Op>Http.ts` and `Read`/`Write`/`ReadWrite` layer
 * picks from. Lives in `internal/`, so the published package doesn't expose it.
 */
import * as datasetsApi from "@distilled.cloud/braintrust/datasets";
import * as Effect from "effect/Effect";
import type { BraintrustAuth, Grant } from "../BraintrustBindings.ts";
import type { Dataset } from "../Dataset.ts";
import type { DatasetFeedbackClient } from "../DatasetFeedback.ts";
import type { FetchDatasetEventsClient } from "../FetchDatasetEvents.ts";
import type { InsertDatasetEventsClient } from "../InsertDatasetEvents.ts";
import type { PreviewDatasetRestoreClient } from "../PreviewDatasetRestore.ts";
import type { RestoreDatasetClient } from "../RestoreDataset.ts";
import type { SummarizeDatasetClient } from "../SummarizeDataset.ts";

export const datasetId = (dataset: Dataset) => dataset.datasetId;

export const DATASET_READ: Grant = { objectType: "dataset", permission: "read" };
export const DATASET_UPDATE: Grant = { objectType: "dataset", permission: "update" };
export const DATASET_DELETE: Grant = { objectType: "dataset", permission: "delete" };

/** Every client method on the dataset, each sending the bound id. */
export const datasetClients = (auth: BraintrustAuth, id: Effect.Effect<string>) => ({
  insert: ((request) =>
    Effect.flatMap(id, (dataset_id) =>
      auth.authorize(datasetsApi.createDatasetInsert({ ...request, dataset_id })),
    )) satisfies InsertDatasetEventsClient,
  fetch: ((request = {}) =>
    Effect.flatMap(id, (dataset_id) =>
      auth.authorize(datasetsApi.createDatasetFetch({ ...request, dataset_id })),
    )) satisfies FetchDatasetEventsClient,
  feedback: ((request) =>
    Effect.flatMap(id, (dataset_id) =>
      auth.authorize(datasetsApi.createDatasetFeedback({ ...request, dataset_id })),
    )) satisfies DatasetFeedbackClient,
  summarize: ((request = {}) =>
    Effect.flatMap(id, (dataset_id) =>
      auth.authorize(datasetsApi.getDatasetSummarize({ ...request, dataset_id })),
    )) satisfies SummarizeDatasetClient,
  previewRestore: ((request) =>
    Effect.flatMap(id, (dataset_id) =>
      auth.authorize(datasetsApi.createDatasetRestorePreview({ ...request, dataset_id })),
    )) satisfies PreviewDatasetRestoreClient,
  restore: ((request) =>
    Effect.flatMap(id, (dataset_id) =>
      auth.authorize(datasetsApi.createDatasetRestore({ ...request, dataset_id })),
    )) satisfies RestoreDatasetClient,
});
