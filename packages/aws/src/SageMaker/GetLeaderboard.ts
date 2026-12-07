import type * as sagemaker from "@distilled.cloud/aws/sagemaker";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Leaderboard } from "./Leaderboard.ts";

/**
 * Runtime binding for `sagemaker:GetLeaderboard` — read a `Leaderboard`'s description and required metrics.
 *
 * Bind this operation to a `Leaderboard` inside a function runtime to get a
 * callable that injects its ARN and grants `sagemaker:GetLeaderboard` on it alone.
 * ### Reading Leaderboards
 * **Example:** Get the Leaderboard
 * ```typescript
 * // init
 * const getLeaderboard = yield* AWS.SageMaker.GetLeaderboard(leaderboard);
 *
 * // runtime
 * const { RequiredMetrics } = yield* getLeaderboard();
 * ```
 *
 * @binding
 */
export interface GetLeaderboard extends Binding.Service<
  GetLeaderboard,
  "AWS.SageMaker.GetLeaderboard",
  <T extends Leaderboard>(
    leaderboard: T,
  ) => Effect.Effect<
    () => Effect.Effect<sagemaker.GetLeaderboardResponse, sagemaker.GetLeaderboardError>
  >
> {}
export const GetLeaderboard = Binding.Service<GetLeaderboard>("AWS.SageMaker.GetLeaderboard");
