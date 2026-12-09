import type * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Experiment } from "./Experiment.ts";

export interface CompleteExperimentRunRequest extends Omit<
  omni.CompleteExperimentRunInput,
  "experimentId"
> {}

/**
 * Runtime binding for `cloudwatch:CompleteExperimentRun` — complete a run of
 * the bound {@link Experiment} that your own code reported: its status becomes
 * `COMPLETED` and the service computes its summary and, when it has a rule,
 * its verdict. The experiment's ID is injected automatically.
 *
 * Provide the implementation with
 * `Effect.provide(AWS.CloudWatchOmni.CompleteExperimentRunHttp)`.
 *
 * ### Running Experiments
 * **Example:** Complete a reported run
 * ```typescript
 * // init — bind the operation to the experiment
 * const completeRun = yield* AWS.CloudWatchOmni.CompleteExperimentRun(experiment);
 *
 * // runtime — after the run's cases have been reported
 * const { run } = yield* completeRun({ runId: "nightly-2026-12-01" });
 * yield* Effect.log(run.summary?.passRate);
 * ```
 *
 * @binding
 */
export interface CompleteExperimentRun extends Binding.Service<
  CompleteExperimentRun,
  "AWS.CloudWatchOmni.CompleteExperimentRun",
  (
    experiment: Experiment,
  ) => Effect.Effect<
    (
      request: CompleteExperimentRunRequest,
    ) => Effect.Effect<omni.CompleteExperimentRunOutput, omni.CompleteExperimentRunError>
  >
> {}

export const CompleteExperimentRun = Binding.Service<CompleteExperimentRun>(
  "AWS.CloudWatchOmni.CompleteExperimentRun",
);
