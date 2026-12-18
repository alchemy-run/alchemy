import * as Datasets from "@distilled.cloud/braintrust/datasets";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindBraintrust } from "../BraintrustBindings.ts";
import type { Dataset } from "../Dataset.ts";

export type PreviewRestoreDatasetRequest = Omit<
  Datasets.CreateDatasetRestorePreviewRequest,
  "dataset_id"
>;

/**
 * Runtime capability to preview restoring a bound Braintrust {@link Dataset} to a previous version.
 *
 * @binding
 * @product Datasets
 */
export interface PreviewRestore extends Binding.Service<
  PreviewRestore,
  "Braintrust.Datasets.PreviewRestore",
  (
    dataset: Dataset,
  ) => Effect.Effect<
    (
      request: PreviewRestoreDatasetRequest,
    ) => Effect.Effect<
      Datasets.DatasetRestorePreviewResponse,
      Datasets.CreateDatasetRestorePreviewError | Cause.TimeoutError,
      RuntimeContext
    >
  >
> {}
export const PreviewRestore = Binding.Service<PreviewRestore>("Braintrust.Datasets.PreviewRestore");

export const PreviewRestoreHttp = Layer.effect(
  PreviewRestore,
  Effect.gen(function* () {
    const auth = yield* bindBraintrust;
    return Effect.fn(function* (dataset: Dataset) {
      const datasetId = yield* dataset.id.asEffect();
      return (request: PreviewRestoreDatasetRequest) =>
        Effect.gen(function* () {
          const dataset_id = yield* datasetId;
          return yield* auth.authorize(
            Datasets.createDatasetRestorePreview({ ...request, dataset_id }),
          );
        });
    });
  }),
);
