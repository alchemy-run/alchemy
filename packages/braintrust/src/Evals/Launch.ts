import * as Evals from "@distilled.cloud/braintrust/evals";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindBraintrust } from "../BraintrustBindings.ts";
import type { Project } from "../Project.ts";

export type LaunchEvalRequest = Omit<Evals.EvalLaunchRequest, "project_id">;

/**
 * Runtime capability to launch an evaluation run inside a bound Braintrust {@link Project}.
 *
 * @binding
 * @product Evals
 */
export interface Launch extends Binding.Service<
  Launch,
  "Braintrust.Evals.Launch",
  (
    project: Project,
  ) => Effect.Effect<
    (
      request: LaunchEvalRequest,
    ) => Effect.Effect<
      Evals.SummarizeExperimentResponse,
      Evals.EvalLaunchError | Cause.TimeoutError,
      RuntimeContext
    >
  >
> {}
export const Launch = Binding.Service<Launch>("Braintrust.Evals.Launch");

export const LaunchHttp = Layer.effect(
  Launch,
  Effect.gen(function* () {
    const auth = yield* bindBraintrust;
    return Effect.fn(function* (project: Project) {
      const projectId = yield* project.id.asEffect();
      return (request: LaunchEvalRequest) =>
        Effect.gen(function* () {
          const project_id = yield* projectId;
          return yield* auth.authorize(Evals.evalLaunch({ ...request, project_id }));
        });
    });
  }),
);
