import type * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Experiment } from "./Experiment.ts";

export interface PutExperimentRunResultsRequest extends Omit<
  omni.PutExperimentRunResultsInput,
  "experimentId"
> {}

/**
 * Runtime binding for `cloudwatch:PutExperimentRunResults` — report a batch of
 * up to 25 scored cases for a run of the bound {@link Experiment} that your
 * own code executes. The first call with a new `runId` creates the run and
 * must include the `run` block. The experiment's ID is injected automatically.
 *
 * Provide the implementation with
 * `Effect.provide(AWS.CloudWatchOmni.PutExperimentRunResultsHttp)`.
 *
 * ### Running Experiments
 * **Example:** Report scored cases
 * ```typescript
 * // init — bind the operation to the experiment
 * const putResults = yield* AWS.CloudWatchOmni.PutExperimentRunResults(experiment);
 *
 * // runtime
 * yield* putResults({
 *   runId: "nightly-2026-12-01",
 *   run: {
 *     producer: { kind: "CUSTOM", name: "nightly-suite" },
 *     dataset: { source: "OTHER", name: "golden-set" },
 *   },
 *   results: [
 *     {
 *       caseId: "refund-policy",
 *       executionStatus: "COMPLETED",
 *       // each turn names the trace your agent emitted for it
 *       turns: [{ traceId, input: "What is the refund window?", output: "30 days." }],
 *       evaluators: [{ evaluatorId: "correctness", score: 0.92 }],
 *     },
 *   ],
 * });
 * ```
 *
 * @binding
 */
export interface PutExperimentRunResults extends Binding.Service<
  PutExperimentRunResults,
  "AWS.CloudWatchOmni.PutExperimentRunResults",
  (
    experiment: Experiment,
  ) => Effect.Effect<
    (
      request: PutExperimentRunResultsRequest,
    ) => Effect.Effect<omni.PutExperimentRunResultsOutput, omni.PutExperimentRunResultsError>
  >
> {}

export const PutExperimentRunResults = Binding.Service<PutExperimentRunResults>(
  "AWS.CloudWatchOmni.PutExperimentRunResults",
);
