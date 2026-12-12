import * as Logs from "@distilled.cloud/braintrust/logs";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindBraintrust } from "../BraintrustBindings.ts";
import type { Project } from "../Project.ts";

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
    project: Project,
  ) => Effect.Effect<
    (
      request: FeedbackProjectLogsRequest,
    ) => Effect.Effect<
      Logs.FeedbackResponseSchema,
      Logs.CreateProjectLogFeedbackError,
      RuntimeContext
    >
  >
> {}
export const Feedback = Binding.Service<Feedback>("Braintrust.Logs.Feedback");

export const FeedbackHttp = Layer.effect(
  Feedback,
  Effect.gen(function* () {
    const auth = yield* bindBraintrust;
    return Effect.fn(function* (project: Project) {
      const projectId = yield* project.id.asEffect();
      return (request: FeedbackProjectLogsRequest) =>
        Effect.gen(function* () {
          const project_id = yield* projectId;
          return yield* auth.authorize(Logs.createProjectLogFeedback({ ...request, project_id }));
        });
    });
  }),
);
