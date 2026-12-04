import type * as external from "@distilled.cloud/aws/backup-external";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";

/**
 * Runtime binding for the `ListAppliances` operation (IAM action
 * `backup-external:ListAppliances`).
 *
 * Lists the backup appliances registered in the account and Region, with
 * their management status, operation mode and health. Provide the implementation with
 * `Effect.provide(AWS.BackupExternal.ListAppliancesHttp)`.
 * ### Appliances
 * **Example:** List Appliances
 * ```typescript
 * const listAppliances = yield* AWS.BackupExternal.ListAppliances();
 *
 * const { Appliances } = yield* listAppliances();
 * const unhealthy = Appliances.filter((a) => a.HealthStatus === "CRITICAL");
 * ```
 *
 * @binding
 */
export interface ListAppliances extends Binding.Service<
  ListAppliances,
  "AWS.BackupExternal.ListAppliances",
  () => Effect.Effect<
    (
      request?: external.ListAppliancesInput,
    ) => Effect.Effect<external.ListAppliancesOutput, external.ListAppliancesError>
  >
> {}
export const ListAppliances = Binding.Service<ListAppliances>("AWS.BackupExternal.ListAppliances");
