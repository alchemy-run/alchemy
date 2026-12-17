import type * as sagemaker from "@distilled.cloud/aws/sagemaker";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Leaderboard } from "./Leaderboard.ts";

export interface AddCandidateRequest extends Omit<
  sagemaker.AddCandidateRequest,
  "LeaderboardArn"
> {}

/**
 * Runtime binding for `sagemaker:AddCandidate` — add a candidate, or more evaluation results for one, to a `Leaderboard`.
 *
 * Bind this operation to a `Leaderboard` inside a function runtime to get a
 * callable that injects its ARN and grants `sagemaker:AddCandidate` on it alone.
 * Each call appends its `EvaluationResults`; adding the same
 * `CandidateConfig` again adds to the existing candidate and returns its
 * `CandidateId`.
 * ### Recording Evaluation Results
 * **Example:** Record an Evaluation Run
 * ```typescript
 * // init
 * const addCandidate = yield* AWS.SageMaker.AddCandidate(leaderboard);
 *
 * // runtime
 * const { CandidateId } = yield* addCandidate({
 *   CandidateConfig: {
 *     CustomerModelConfig: { ModelRef: "amazon.nova-lite-v1:0", EvalCriteriaArn: criteriaArn },
 *   },
 *   EvaluationResults: [
 *     {
 *       CriterionName: "correctness",
 *       Metrics: { score: 0.91 },
 *       RecordedAt: new Date(),
 *     },
 *   ],
 * });
 * ```
 *
 * @binding
 */
export interface AddCandidate extends Binding.Service<
  AddCandidate,
  "AWS.SageMaker.AddCandidate",
  <T extends Leaderboard>(
    leaderboard: T,
  ) => Effect.Effect<
    (
      request: AddCandidateRequest,
    ) => Effect.Effect<sagemaker.AddCandidateResponse, sagemaker.AddCandidateError>
  >
> {}
export const AddCandidate = Binding.Service<AddCandidate>("AWS.SageMaker.AddCandidate");
