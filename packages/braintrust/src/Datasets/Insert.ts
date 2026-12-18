import * as Datasets from "@distilled.cloud/braintrust/datasets";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindBraintrust } from "../BraintrustBindings.ts";
import type { Dataset } from "../Dataset.ts";

export type InsertDatasetRequest = Omit<Datasets.CreateDatasetInsertRequest, "dataset_id">;

/**
 * Runtime capability to insert records into a bound Braintrust {@link Dataset}.
 *
 * ### Inserting dataset records from a runtime
 * ```typescript
 * const insert = yield* Braintrust.Datasets.Insert(dataset);
 * yield* insert({
 *   events: [{ input: "What is 2+2?", expected: "4" }],
 * });
 * ```
 *
 * @binding
 * @product Datasets
 */
export interface Insert extends Binding.Service<
  Insert,
  "Braintrust.Datasets.Insert",
  (
    dataset: Dataset,
  ) => Effect.Effect<
    (
      request: InsertDatasetRequest,
    ) => Effect.Effect<
      Datasets.InsertEventsResponse,
      Datasets.CreateDatasetInsertError | Cause.TimeoutError,
      RuntimeContext
    >
  >
> {}
export const Insert = Binding.Service<Insert>("Braintrust.Datasets.Insert");

export const InsertHttp = Layer.effect(
  Insert,
  Effect.gen(function* () {
    const auth = yield* bindBraintrust;
    return Effect.fn(function* (dataset: Dataset) {
      const datasetId = yield* dataset.id.asEffect();
      return (request: InsertDatasetRequest) =>
        Effect.gen(function* () {
          const dataset_id = yield* datasetId;
          return yield* auth.authorize(Datasets.createDatasetInsert({ ...request, dataset_id }));
        });
    });
  }),
);
