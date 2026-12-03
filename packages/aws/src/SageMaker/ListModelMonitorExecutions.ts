import type * as preview from "@distilled.cloud/aws/unstable/sagemaker";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { ModelMonitorConfig } from "./ModelMonitorConfig.ts";

export interface ListModelMonitorExecutionsRequest extends Omit<
  preview.ListModelMonitorExecutionsRequest,
  "ModelMonitorConfigNameOrArn"
> {}

/**
 * Runtime binding for `sagemaker:ListModelMonitorExecutions` — list the runs of a `ModelMonitorConfig`, newest first (preview).
 *
 * Bind this operation to a `ModelMonitorConfig` inside a function runtime to get a
 * callable that injects its ARN and grants `sagemaker:ListModelMonitorExecutions` on it alone.
 * ### Reading Monitor Runs
 * **Example:** Failed Runs This Week
 * ```typescript
 * // init
 * const listExecutions = yield* AWS.SageMaker.ListModelMonitorExecutions(monitor);
 *
 * // runtime
 * const { ModelMonitorExecutionSummaries } = yield* listExecutions({
 *   StatusEquals: "Failed",
 *   ScheduledAfter: weekAgo,
 * });
 * ```
 *
 * @binding
 */
export interface ListModelMonitorExecutions extends Binding.Service<
  ListModelMonitorExecutions,
  "AWS.SageMaker.ListModelMonitorExecutions",
  <T extends ModelMonitorConfig>(
    monitor: T,
  ) => Effect.Effect<
    (
      request?: ListModelMonitorExecutionsRequest,
    ) => Effect.Effect<
      preview.ListModelMonitorExecutionsResponse,
      preview.ListModelMonitorExecutionsError
    >
  >
> {}
export const ListModelMonitorExecutions = Binding.Service<ListModelMonitorExecutions>(
  "AWS.SageMaker.ListModelMonitorExecutions",
);
