import * as Experiments from "@distilled.cloud/braintrust/experiments";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindBraintrust } from "../BraintrustBindings.ts";
import type { Experiment } from "../Experiment.ts";

export type SummarizeExperimentRequest = Omit<
  Experiments.GetExperimentSummarizeRequest,
  "experiment_id"
>;

/**
 * Runtime capability to summarize a bound Braintrust {@link Experiment}.
 *
 * @binding
 * @product Experiments
 */
export interface Summarize extends Binding.Service<
  Summarize,
  "Braintrust.Experiments.Summarize",
  (
    experiment: Experiment,
  ) => Effect.Effect<
    (
      request?: SummarizeExperimentRequest,
    ) => Effect.Effect<
      Experiments.SummarizeExperimentResponse,
      Experiments.GetExperimentSummarizeError | Cause.TimeoutError,
      RuntimeContext
    >
  >
> {}
export const Summarize = Binding.Service<Summarize>("Braintrust.Experiments.Summarize");

export const SummarizeHttp = Layer.effect(
  Summarize,
  Effect.gen(function* () {
    const auth = yield* bindBraintrust;
    return Effect.fn(function* (experiment: Experiment) {
      const experimentId = yield* experiment.id.asEffect();
      return (request: SummarizeExperimentRequest = {}) =>
        Effect.gen(function* () {
          const experiment_id = yield* experimentId;
          return yield* auth.authorize(
            Experiments.getExperimentSummarize({ ...request, experiment_id }),
          );
        });
    });
  }),
);
