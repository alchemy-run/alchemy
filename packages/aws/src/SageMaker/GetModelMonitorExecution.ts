import type * as preview from "@distilled.cloud/aws/unstable/sagemaker";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { ModelMonitorConfig } from "./ModelMonitorConfig.ts";

export interface GetModelMonitorExecutionRequest extends Omit<
  preview.GetModelMonitorExecutionRequest,
  "ModelMonitorConfigNameOrArn"
> {}

/**
 * Runtime binding for `sagemaker:GetModelMonitorExecution` — read one scheduled run of a `ModelMonitorConfig` (preview).
 *
 * Bind this operation to a `ModelMonitorConfig` inside a function runtime to get a
 * callable that injects its ARN and grants `sagemaker:GetModelMonitorExecution` on it alone.
 * Runs are identified by the time they were scheduled for;
 * `ListModelMonitorExecutions` returns them.
 * ### Reading Monitor Runs
 * **Example:** Get One Run
 * ```typescript
 * // init
 * const getExecution = yield* AWS.SageMaker.GetModelMonitorExecution(monitor);
 *
 * // runtime
 * const execution = yield* getExecution({ ScheduledAt: scheduledAt });
 * ```
 *
 * @binding
 */
export interface GetModelMonitorExecution extends Binding.Service<
  GetModelMonitorExecution,
  "AWS.SageMaker.GetModelMonitorExecution",
  <T extends ModelMonitorConfig>(
    monitor: T,
  ) => Effect.Effect<
    (
      request: GetModelMonitorExecutionRequest,
    ) => Effect.Effect<
      preview.GetModelMonitorExecutionResponse,
      preview.GetModelMonitorExecutionError
    >
  >
> {}
export const GetModelMonitorExecution = Binding.Service<GetModelMonitorExecution>(
  "AWS.SageMaker.GetModelMonitorExecution",
);
