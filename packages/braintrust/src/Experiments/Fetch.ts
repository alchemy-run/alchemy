import * as Experiments from "@distilled.cloud/braintrust/experiments";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindBraintrust } from "../BraintrustBindings.ts";
import type { Experiment } from "../Experiment.ts";

export type FetchExperimentRequest = Omit<
  Experiments.CreateExperimentFetchRequest,
  "experiment_id"
>;

/**
 * Runtime capability to fetch events from a bound Braintrust {@link Experiment}.
 *
 * @binding
 * @product Experiments
 */
export interface Fetch extends Binding.Service<
  Fetch,
  "Braintrust.Experiments.Fetch",
  (
    experiment: Experiment,
  ) => Effect.Effect<
    (
      request?: FetchExperimentRequest,
    ) => Effect.Effect<
      Experiments.FetchExperimentEventsResponse,
      Experiments.CreateExperimentFetchError | Cause.TimeoutError,
      RuntimeContext
    >
  >
> {}
export const Fetch = Binding.Service<Fetch>("Braintrust.Experiments.Fetch");

export const FetchHttp = Layer.effect(
  Fetch,
  Effect.gen(function* () {
    const auth = yield* bindBraintrust;
    return Effect.fn(function* (experiment: Experiment) {
      const experimentId = yield* experiment.id.asEffect();
      return (request: FetchExperimentRequest = {}) =>
        Effect.gen(function* () {
          const experiment_id = yield* experimentId;
          return yield* auth.authorize(
            Experiments.createExperimentFetch({ ...request, experiment_id }),
          );
        });
    });
  }),
);
