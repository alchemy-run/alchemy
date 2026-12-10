import * as Datasets from "@distilled.cloud/braintrust/datasets";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindBraintrust } from "../BraintrustBindings.ts";
import type { Dataset } from "../Dataset.ts";

export type FeedbackDatasetRequest = Omit<Datasets.CreateDatasetFeedbackRequest, "dataset_id">;

/**
 * Runtime capability to submit feedback on records in a bound Braintrust {@link Dataset}.
 *
 * @binding
 * @product Datasets
 */
export interface Feedback extends Binding.Service<
  Feedback,
  "Braintrust.Datasets.Feedback",
  (
    dataset: Dataset,
  ) => Effect.Effect<
    (
      request: FeedbackDatasetRequest,
    ) => Effect.Effect<
      Datasets.FeedbackResponseSchema,
      Datasets.CreateDatasetFeedbackError,
      RuntimeContext
    >
  >
> {}
export const Feedback = Binding.Service<Feedback>("Braintrust.Datasets.Feedback");

export const FeedbackHttp = Layer.effect(
  Feedback,
  Effect.gen(function* () {
    const auth = yield* bindBraintrust;
    return Effect.fn(function* (dataset: Dataset) {
      const datasetId = yield* dataset.id.asEffect();
      return (request: FeedbackDatasetRequest) =>
        Effect.gen(function* () {
          const dataset_id = yield* datasetId;
          return yield* auth.authorize(Datasets.createDatasetFeedback({ ...request, dataset_id }));
        });
    });
  }),
);
