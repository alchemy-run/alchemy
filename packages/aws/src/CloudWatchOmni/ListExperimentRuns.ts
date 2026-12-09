import type * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Experiment } from "./Experiment.ts";

export interface ListExperimentRunsRequest extends Omit<
  omni.ListExperimentRunsInput,
  "experimentId"
> {}

/**
 * Runtime binding for `cloudwatch:ListExperimentRuns` — list the runs of the
 * bound {@link Experiment}, newest first. The experiment's ID is injected
 * automatically.
 *
 * Provide the implementation with
 * `Effect.provide(AWS.CloudWatchOmni.ListExperimentRunsHttp)`.
 *
 * ### Reading Experiment Runs
 * **Example:** List an experiment's runs
 * ```typescript
 * // init — bind the operation to the experiment
 * const listRuns = yield* AWS.CloudWatchOmni.ListExperimentRuns(experiment);
 *
 * // runtime
 * const { items } = yield* listRuns({ maxResults: 10 });
 * ```
 *
 * @binding
 */
export interface ListExperimentRuns extends Binding.Service<
  ListExperimentRuns,
  "AWS.CloudWatchOmni.ListExperimentRuns",
  (
    experiment: Experiment,
  ) => Effect.Effect<
    (
      request?: ListExperimentRunsRequest,
    ) => Effect.Effect<omni.ListExperimentRunsOutput, omni.ListExperimentRunsError>
  >
> {}

export const ListExperimentRuns = Binding.Service<ListExperimentRuns>(
  "AWS.CloudWatchOmni.ListExperimentRuns",
);
