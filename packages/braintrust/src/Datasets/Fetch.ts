import * as Datasets from "@distilled.cloud/braintrust/datasets";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindBraintrust } from "../BraintrustBindings.ts";
import type { Dataset } from "../Dataset.ts";

export type FetchDatasetRequest = Omit<Datasets.CreateDatasetFetchRequest, "dataset_id">;

/**
 * Runtime capability to fetch events from a bound Braintrust {@link Dataset}.
 *
 * @binding
 * @product Datasets
 */
export interface Fetch extends Binding.Service<
  Fetch,
  "Braintrust.Datasets.Fetch",
  (
    dataset: Dataset,
  ) => Effect.Effect<
    (
      request?: FetchDatasetRequest,
    ) => Effect.Effect<
      Datasets.FetchDatasetEventsResponse,
      Datasets.CreateDatasetFetchError | Cause.TimeoutError,
      RuntimeContext
    >
  >
> {}
export const Fetch = Binding.Service<Fetch>("Braintrust.Datasets.Fetch");

export const FetchHttp = Layer.effect(
  Fetch,
  Effect.gen(function* () {
    const auth = yield* bindBraintrust;
    return Effect.fn(function* (dataset: Dataset) {
      const datasetId = yield* dataset.id.asEffect();
      return (request: FetchDatasetRequest = {}) =>
        Effect.gen(function* () {
          const dataset_id = yield* datasetId;
          return yield* auth.authorize(Datasets.createDatasetFetch({ ...request, dataset_id }));
        });
    });
  }),
);
