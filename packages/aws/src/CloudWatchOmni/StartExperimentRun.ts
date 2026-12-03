import type * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Experiment } from "./Experiment.ts";

export interface StartExperimentRunRequest extends Omit<
  omni.StartExperimentRunInput,
  "experimentId"
> {}

/**
 * Runtime binding for `cloudwatch:StartExperimentRun` — start a hosted run of
 * the bound {@link Experiment}: the service runs the dataset's cases against
 * one version of the target with a Bedrock AgentCore batch evaluation and
 * scores them with the given evaluators. The experiment's ID is injected
 * automatically.
 *
 * Provide the implementation with
 * `Effect.provide(AWS.CloudWatchOmni.StartExperimentRunHttp)`.
 *
 * ### Running Experiments
 * **Example:** Start a hosted run
 * ```typescript
 * // init — bind the operation to the experiment
 * const startRun = yield* AWS.CloudWatchOmni.StartExperimentRun(experiment);
 *
 * // runtime
 * const { run } = yield* startRun({
 *   target: { agentCoreRuntime: { endpointArn, version: "7" } },
 *   dataset: { source: "AGENTCORE", id: datasetId },
 *   evaluators: [{ evaluatorId: "Builtin.Correctness" }],
 * });
 * ```
 *
 * @binding
 */
export interface StartExperimentRun extends Binding.Service<
  StartExperimentRun,
  "AWS.CloudWatchOmni.StartExperimentRun",
  (
    experiment: Experiment,
  ) => Effect.Effect<
    (
      request: StartExperimentRunRequest,
    ) => Effect.Effect<omni.StartExperimentRunOutput, omni.StartExperimentRunError>
  >
> {}

export const StartExperimentRun = Binding.Service<StartExperimentRun>(
  "AWS.CloudWatchOmni.StartExperimentRun",
);
