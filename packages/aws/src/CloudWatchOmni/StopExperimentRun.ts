import type * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Experiment } from "./Experiment.ts";

export interface StopExperimentRunRequest extends Omit<
  omni.StopExperimentRunInput,
  "experimentId"
> {}

/**
 * Runtime binding for `cloudwatch:StopExperimentRun` — stop a run of the bound
 * {@link Experiment}: it ends as `DID_NOT_FINISH` with the status reason
 * `STOPPED`. The experiment's ID is injected automatically.
 *
 * Provide the implementation with
 * `Effect.provide(AWS.CloudWatchOmni.StopExperimentRunHttp)`.
 *
 * ### Running Experiments
 * **Example:** Stop a run
 * ```typescript
 * // init — bind the operation to the experiment
 * const stopRun = yield* AWS.CloudWatchOmni.StopExperimentRun(experiment);
 *
 * // runtime
 * yield* stopRun({ runId: "nightly-2026-12-01", detail: "superseded by a newer build" });
 * ```
 *
 * @binding
 */
export interface StopExperimentRun extends Binding.Service<
  StopExperimentRun,
  "AWS.CloudWatchOmni.StopExperimentRun",
  (
    experiment: Experiment,
  ) => Effect.Effect<
    (
      request: StopExperimentRunRequest,
    ) => Effect.Effect<omni.StopExperimentRunOutput, omni.StopExperimentRunError>
  >
> {}

export const StopExperimentRun = Binding.Service<StopExperimentRun>(
  "AWS.CloudWatchOmni.StopExperimentRun",
);
