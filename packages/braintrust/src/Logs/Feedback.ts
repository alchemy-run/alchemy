import * as Logs from "@distilled.cloud/braintrust/logs";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindBraintrust } from "../BraintrustBindings.ts";
import type { ProjectReference } from "../Project.ts";
import { feedbackTransport } from "../Transport.ts";

export type FeedbackProjectLogsRequest = Omit<Logs.CreateProjectLogFeedbackRequest, "project_id">;

/**
 * Runtime capability to attach feedback/scores to log events in a bound Braintrust {@link Project}.
 *
 * @binding
 * @product Logs
 */
export interface Feedback extends Binding.Service<
  Feedback,
  "Braintrust.Logs.Feedback",
  (
    project: ProjectReference,
  ) => Effect.Effect<
    (
      request: FeedbackProjectLogsRequest,
    ) => Effect.Effect<
      Logs.FeedbackResponseSchema,
      Logs.CreateProjectLogFeedbackError | Cause.TimeoutError,
      RuntimeContext
    >
  >
> {}
export const Feedback = Binding.Service<Feedback>("Braintrust.Logs.Feedback");

export const FeedbackHttp = Layer.effect(
  Feedback,
  Effect.gen(function* () {
    const auth = yield* bindBraintrust;
    return Effect.fn(function* (project: ProjectReference) {
      const projectId = yield* project.id.asEffect();
      return (request: FeedbackProjectLogsRequest) =>
        Effect.gen(function* () {
          const project_id = yield* projectId;
          return yield* auth.authorize(
            Logs.createProjectLogFeedback({ ...request, project_id }),
            feedbackTransport(auth.transport),
          );
        });
    });
  }),
);
