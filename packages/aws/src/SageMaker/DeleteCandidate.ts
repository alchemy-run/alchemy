import type * as sagemaker from "@distilled.cloud/aws/sagemaker";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Leaderboard } from "./Leaderboard.ts";

export interface DeleteCandidateRequest extends Omit<
  sagemaker.DeleteCandidateRequest,
  "LeaderboardArn"
> {}

/**
 * Runtime binding for `sagemaker:DeleteCandidate` — remove a candidate and all of its evaluation results from a `Leaderboard`.
 *
 * Bind this operation to a `Leaderboard` inside a function runtime to get a
 * callable that injects its ARN and grants `sagemaker:DeleteCandidate` on it alone.
 * Use it for candidates the runtime added itself; a candidate declared as
 * `AWS.SageMaker.LeaderboardCandidate` is added back on the next deploy.
 * ### Removing Candidates
 * **Example:** Delete a Candidate
 * ```typescript
 * // init
 * const deleteCandidate = yield* AWS.SageMaker.DeleteCandidate(leaderboard);
 *
 * // runtime
 * yield* deleteCandidate({ CandidateId: candidateId });
 * ```
 *
 * @binding
 */
export interface DeleteCandidate extends Binding.Service<
  DeleteCandidate,
  "AWS.SageMaker.DeleteCandidate",
  <T extends Leaderboard>(
    leaderboard: T,
  ) => Effect.Effect<
    (
      request: DeleteCandidateRequest,
    ) => Effect.Effect<sagemaker.DeleteCandidateResponse, sagemaker.DeleteCandidateError>
  >
> {}
export const DeleteCandidate = Binding.Service<DeleteCandidate>("AWS.SageMaker.DeleteCandidate");
