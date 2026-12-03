import type * as sagemaker from "@distilled.cloud/aws/sagemaker";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Leaderboard } from "./Leaderboard.ts";

export interface ListCandidatesRequest extends Omit<
  sagemaker.ListCandidatesRequest,
  "LeaderboardArn"
> {}

/**
 * Runtime binding for `sagemaker:ListCandidates` — list and rank the candidates on a `Leaderboard`.
 *
 * Bind this operation to a `Leaderboard` inside a function runtime to get a
 * callable that injects its ARN and grants `sagemaker:ListCandidates` on it alone.
 * Each candidate carries the metrics of its most recent run per criterion;
 * use `GetCandidate` for all of them.
 * ### Ranking Candidates
 * **Example:** Top Candidates by Score
 * ```typescript
 * // init
 * const listCandidates = yield* AWS.SageMaker.ListCandidates(leaderboard);
 *
 * // runtime
 * const { Candidates } = yield* listCandidates({
 *   SortBy: "METRIC",
 *   SortMetric: { CriterionName: "correctness", MetricName: "score" },
 *   SortOrder: "DESCENDING",
 *   MaxResults: 10,
 * });
 * ```
 *
 * @binding
 */
export interface ListCandidates extends Binding.Service<
  ListCandidates,
  "AWS.SageMaker.ListCandidates",
  <T extends Leaderboard>(
    leaderboard: T,
  ) => Effect.Effect<
    (
      request?: ListCandidatesRequest,
    ) => Effect.Effect<sagemaker.ListCandidatesResponse, sagemaker.ListCandidatesError>
  >
> {}
export const ListCandidates = Binding.Service<ListCandidates>("AWS.SageMaker.ListCandidates");
