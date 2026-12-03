import type * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Slo } from "./Slo.ts";

export interface BatchGetOmniSloReportRequest extends Omit<
  omni.BatchGetOmniSloReportInput,
  "spaceId" | "sloIds"
> {}

/**
 * Runtime binding for `cloudwatch:BatchGetOmniSloReport` — read the bound
 * {@link Slo}'s measurements as of now: state, attainment, error budget
 * consumed, burn rate over one recent window, and the estimated time the
 * budget runs out. The SLO's space and ID are injected automatically.
 *
 * `GetOmniSlo` reports the measurement taken when the state last changed;
 * this reports the live figure.
 *
 * Provide the implementation with
 * `Effect.provide(AWS.CloudWatchOmni.BatchGetOmniSloReportHttp)`.
 *
 * ### Reading SLOs
 * **Example:** Read an SLO's error budget and burn rate
 * ```typescript
 * // init — bind the operation to the SLO
 * const getReport = yield* AWS.CloudWatchOmni.BatchGetOmniSloReport(availability);
 *
 * // runtime
 * const { reports } = yield* getReport({ burnRate: { windowMinutes: 60 } });
 * const report = reports[0];
 * yield* Effect.log(report?.errorBudgetConsumedRatio, report?.burnRate?.value);
 * ```
 *
 * @binding
 */
export interface BatchGetOmniSloReport extends Binding.Service<
  BatchGetOmniSloReport,
  "AWS.CloudWatchOmni.BatchGetOmniSloReport",
  (
    slo: Slo,
  ) => Effect.Effect<
    (
      request?: BatchGetOmniSloReportRequest,
    ) => Effect.Effect<omni.BatchGetOmniSloReportOutput, omni.BatchGetOmniSloReportError>
  >
> {}

export const BatchGetOmniSloReport = Binding.Service<BatchGetOmniSloReport>(
  "AWS.CloudWatchOmni.BatchGetOmniSloReport",
);
