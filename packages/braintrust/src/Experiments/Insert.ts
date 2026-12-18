import * as Experiments from "@distilled.cloud/braintrust/experiments";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindBraintrust } from "../BraintrustBindings.ts";
import type { Experiment } from "../Experiment.ts";

export type InsertExperimentRequest = Omit<
  Experiments.CreateExperimentInsertRequest,
  "experiment_id"
>;

/**
 * Runtime capability to insert events into a bound Braintrust {@link Experiment}.
 *
 * @binding
 * @product Experiments
 */
export interface Insert extends Binding.Service<
  Insert,
  "Braintrust.Experiments.Insert",
  (
    experiment: Experiment,
  ) => Effect.Effect<
    (
      request: InsertExperimentRequest,
    ) => Effect.Effect<
      Experiments.InsertEventsResponse,
      Experiments.CreateExperimentInsertError | Cause.TimeoutError,
      RuntimeContext
    >
  >
> {}
export const Insert = Binding.Service<Insert>("Braintrust.Experiments.Insert");

export const InsertHttp = Layer.effect(
  Insert,
  Effect.gen(function* () {
    const auth = yield* bindBraintrust;
    return Effect.fn(function* (experiment: Experiment) {
      const experimentId = yield* experiment.id.asEffect();
      return (request: InsertExperimentRequest) =>
        Effect.gen(function* () {
          const experiment_id = yield* experimentId;
          return yield* auth.authorize(
            Experiments.createExperimentInsert({ ...request, experiment_id }),
          );
        });
    });
  }),
);
