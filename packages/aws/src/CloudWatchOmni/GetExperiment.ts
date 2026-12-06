import type * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Experiment } from "./Experiment.ts";

export interface GetExperimentRequest extends Omit<omni.GetExperimentInput, "experimentId"> {}

/**
 * Runtime binding for `cloudwatch:GetExperiment` — read the bound {@link
 * Experiment}: its target, configuration, run count, latest run and baseline
 * run. The experiment's ID is injected automatically.
 *
 * Provide the implementation with
 * `Effect.provide(AWS.CloudWatchOmni.GetExperimentHttp)`.
 *
 * ### Reading Experiments
 * **Example:** Read an experiment's latest run
 * ```typescript
 * // init — bind the operation to the experiment
 * const getExperiment = yield* AWS.CloudWatchOmni.GetExperiment(experiment);
 *
 * // runtime
 * const { experiment: details } = yield* getExperiment();
 * yield* Effect.log(details.latestRun?.verdict);
 * ```
 *
 * @binding
 */
export interface GetExperiment extends Binding.Service<
  GetExperiment,
  "AWS.CloudWatchOmni.GetExperiment",
  (
    experiment: Experiment,
  ) => Effect.Effect<
    (
      request?: GetExperimentRequest,
    ) => Effect.Effect<omni.GetExperimentOutput, omni.GetExperimentError>
  >
> {}

export const GetExperiment = Binding.Service<GetExperiment>("AWS.CloudWatchOmni.GetExperiment");
