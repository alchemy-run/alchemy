import * as Datasets from "@distilled.cloud/braintrust/datasets";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindBraintrust } from "../BraintrustBindings.ts";
import type { Dataset } from "../Dataset.ts";

export type SummarizeDatasetRequest = Omit<Datasets.GetDatasetSummarizeRequest, "dataset_id">;

/**
 * Runtime capability to summarize a bound Braintrust {@link Dataset}.
 *
 * @binding
 * @product Datasets
 */
export interface Summarize extends Binding.Service<
  Summarize,
  "Braintrust.Datasets.Summarize",
  (
    dataset: Dataset,
  ) => Effect.Effect<
    (
      request?: SummarizeDatasetRequest,
    ) => Effect.Effect<
      Datasets.SummarizeDatasetResponse,
      Datasets.GetDatasetSummarizeError | Cause.TimeoutError,
      RuntimeContext
    >
  >
> {}
export const Summarize = Binding.Service<Summarize>("Braintrust.Datasets.Summarize");

export const SummarizeHttp = Layer.effect(
  Summarize,
  Effect.gen(function* () {
    const auth = yield* bindBraintrust;
    return Effect.fn(function* (dataset: Dataset) {
      const datasetId = yield* dataset.id.asEffect();
      return (request: SummarizeDatasetRequest = {}) =>
        Effect.gen(function* () {
          const dataset_id = yield* datasetId;
          return yield* auth.authorize(Datasets.getDatasetSummarize({ ...request, dataset_id }));
        });
    });
  }),
);
