import * as Datasets from "@distilled.cloud/braintrust/datasets";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindBraintrust } from "../BraintrustBindings.ts";
import type { Dataset } from "../Dataset.ts";

export type RestoreDatasetRequest = Omit<Datasets.CreateDatasetRestoreRequest, "dataset_id">;

/**
 * Runtime capability to restore a bound Braintrust {@link Dataset} to a previous version.
 *
 * @binding
 * @product Datasets
 */
export interface Restore extends Binding.Service<
  Restore,
  "Braintrust.Datasets.Restore",
  (
    dataset: Dataset,
  ) => Effect.Effect<
    (
      request: RestoreDatasetRequest,
    ) => Effect.Effect<
      Datasets.DatasetRestoreResponse,
      Datasets.CreateDatasetRestoreError | Cause.TimeoutError,
      RuntimeContext
    >
  >
> {}
export const Restore = Binding.Service<Restore>("Braintrust.Datasets.Restore");

export const RestoreHttp = Layer.effect(
  Restore,
  Effect.gen(function* () {
    const auth = yield* bindBraintrust;
    return Effect.fn(function* (dataset: Dataset) {
      const datasetId = yield* dataset.id.asEffect();
      return (request: RestoreDatasetRequest) =>
        Effect.gen(function* () {
          const dataset_id = yield* datasetId;
          return yield* auth.authorize(Datasets.createDatasetRestore({ ...request, dataset_id }));
        });
    });
  }),
);
