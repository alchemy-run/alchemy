import type * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Experiment } from "./Experiment.ts";

export interface GetExperimentRunRequest extends Omit<omni.GetExperimentRunInput, "experimentId"> {}

/**
 * Runtime binding for `cloudwatch:GetExperimentRun` — read one run of the
 * bound {@link Experiment}: its status, progress, case summary, evaluator
 * metrics and, when it has a rule, its verdict. The experiment's ID is
 * injected automatically.
 *
 * Provide the implementation with
 * `Effect.provide(AWS.CloudWatchOmni.GetExperimentRunHttp)`.
 *
 * ### Reading Experiment Runs
 * **Example:** Check a run's verdict
 * ```typescript
 * // init — bind the operation to the experiment
 * const getRun = yield* AWS.CloudWatchOmni.GetExperimentRun(experiment);
 *
 * // runtime
 * const { run } = yield* getRun({ runId: "nightly-2026-12-01" });
 * yield* Effect.log(run.status, run.verdict);
 * ```
 *
 * @binding
 */
export interface GetExperimentRun extends Binding.Service<
  GetExperimentRun,
  "AWS.CloudWatchOmni.GetExperimentRun",
  (
    experiment: Experiment,
  ) => Effect.Effect<
    (
      request: GetExperimentRunRequest,
    ) => Effect.Effect<omni.GetExperimentRunOutput, omni.GetExperimentRunError>
  >
> {}

export const GetExperimentRun = Binding.Service<GetExperimentRun>(
  "AWS.CloudWatchOmni.GetExperimentRun",
);
