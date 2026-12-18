import * as Experiments from "@distilled.cloud/braintrust/experiments";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindBraintrust } from "../BraintrustBindings.ts";
import type { Experiment } from "../Experiment.ts";
import { feedbackTransport } from "../Transport.ts";

export type FeedbackExperimentRequest = Omit<
  Experiments.CreateExperimentFeedbackRequest,
  "experiment_id"
>;

/**
 * Runtime capability to submit feedback on events in a bound Braintrust {@link Experiment}.
 *
 * @binding
 * @product Experiments
 */
export interface Feedback extends Binding.Service<
  Feedback,
  "Braintrust.Experiments.Feedback",
  (
    experiment: Experiment,
  ) => Effect.Effect<
    (
      request: FeedbackExperimentRequest,
    ) => Effect.Effect<
      Experiments.FeedbackResponseSchema,
      Experiments.CreateExperimentFeedbackError | Cause.TimeoutError,
      RuntimeContext
    >
  >
> {}
export const Feedback = Binding.Service<Feedback>("Braintrust.Experiments.Feedback");

export const FeedbackHttp = Layer.effect(
  Feedback,
  Effect.gen(function* () {
    const auth = yield* bindBraintrust;
    return Effect.fn(function* (experiment: Experiment) {
      const experimentId = yield* experiment.id.asEffect();
      return (request: FeedbackExperimentRequest) =>
        Effect.gen(function* () {
          const experiment_id = yield* experimentId;
          return yield* auth.authorize(
            Experiments.createExperimentFeedback({ ...request, experiment_id }),
            feedbackTransport(auth.transport),
          );
        });
    });
  }),
);
