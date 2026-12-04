import type * as sagemaker from "@distilled.cloud/aws/sagemaker";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Leaderboard } from "./Leaderboard.ts";

export interface GetCandidateRequest extends Omit<
  sagemaker.GetCandidateRequest,
  "LeaderboardArn"
> {}

/**
 * Runtime binding for `sagemaker:GetCandidate` — read a candidate on a `Leaderboard`, with all of its evaluation results.
 *
 * Bind this operation to a `Leaderboard` inside a function runtime to get a
 * callable that injects its ARN and grants `sagemaker:GetCandidate` on it alone.
 * ### Reading Candidates
 * **Example:** Get a Candidate
 * ```typescript
 * // init
 * const getCandidate = yield* AWS.SageMaker.GetCandidate(leaderboard);
 *
 * // runtime
 * const { EvaluationResults } = yield* getCandidate({ CandidateId: candidateId });
 * ```
 *
 * @binding
 */
export interface GetCandidate extends Binding.Service<
  GetCandidate,
  "AWS.SageMaker.GetCandidate",
  <T extends Leaderboard>(
    leaderboard: T,
  ) => Effect.Effect<
    (
      request: GetCandidateRequest,
    ) => Effect.Effect<sagemaker.GetCandidateResponse, sagemaker.GetCandidateError>
  >
> {}
export const GetCandidate = Binding.Service<GetCandidate>("AWS.SageMaker.GetCandidate");
