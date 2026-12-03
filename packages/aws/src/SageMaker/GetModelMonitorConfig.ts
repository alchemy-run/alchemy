import type * as preview from "@distilled.cloud/aws/unstable/sagemaker";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { ModelMonitorConfig } from "./ModelMonitorConfig.ts";

/**
 * Runtime binding for `sagemaker:GetModelMonitorConfig` — read a `ModelMonitorConfig`'s status, schedule and criteria (preview).
 *
 * Bind this operation to a `ModelMonitorConfig` inside a function runtime to get a
 * callable that injects its ARN and grants `sagemaker:GetModelMonitorConfig` on it alone.
 * ### Reading Monitors
 * **Example:** Check Whether a Monitor Is Running
 * ```typescript
 * // init
 * const getMonitor = yield* AWS.SageMaker.GetModelMonitorConfig(monitor);
 *
 * // runtime
 * const { Status, ScheduleConfig } = yield* getMonitor();
 * ```
 *
 * @binding
 */
export interface GetModelMonitorConfig extends Binding.Service<
  GetModelMonitorConfig,
  "AWS.SageMaker.GetModelMonitorConfig",
  <T extends ModelMonitorConfig>(
    monitor: T,
  ) => Effect.Effect<
    () => Effect.Effect<preview.GetModelMonitorConfigResponse, preview.GetModelMonitorConfigError>
  >
> {}
export const GetModelMonitorConfig = Binding.Service<GetModelMonitorConfig>(
  "AWS.SageMaker.GetModelMonitorConfig",
);
