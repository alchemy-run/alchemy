import type * as external from "@distilled.cloud/aws/backup-external";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";

/**
 * Runtime binding for the `GetApplianceSizingRecommendation` operation (IAM action
 * `backup-external:GetApplianceSizingRecommendation`).
 *
 * Calculates how many appliance nodes, and how much data and metadata
 * storage per node, a set of workloads needs over a projection period. It
 * reads no appliance: it is a calculation over the workloads you describe. Provide the implementation with
 * `Effect.provide(AWS.BackupExternal.GetApplianceSizingRecommendationHttp)`.
 * ### Sizing an Appliance
 * **Example:** Size An Appliance For A VMware Workload
 * ```typescript
 * const getSizing = yield* AWS.BackupExternal.GetApplianceSizingRecommendation();
 *
 * const { Projections } = yield* getSizing({
 *   NodeType: "VMWARE",
 *   ProjectionYears: 3,
 *   Workloads: [
 *     {
 *       InitialSizeTiB: 10,
 *       ChangeRatePercent: 2,
 *       AnnualGrowthRatePercent: 10,
 *       BackupConfiguration: {
 *         VmwareVm: {
 *           BackupRules: [{ Frequency: 1, FrequencyUnit: "DAYS", DeleteAfterDays: 30 }],
 *         },
 *       },
 *     },
 *   ],
 * });
 * ```
 *
 * @binding
 */
export interface GetApplianceSizingRecommendation extends Binding.Service<
  GetApplianceSizingRecommendation,
  "AWS.BackupExternal.GetApplianceSizingRecommendation",
  () => Effect.Effect<
    (
      request: external.GetApplianceSizingRecommendationInput,
    ) => Effect.Effect<
      external.GetApplianceSizingRecommendationOutput,
      external.GetApplianceSizingRecommendationError
    >
  >
> {}
export const GetApplianceSizingRecommendation = Binding.Service<GetApplianceSizingRecommendation>(
  "AWS.BackupExternal.GetApplianceSizingRecommendation",
);
