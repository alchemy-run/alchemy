import type * as external from "@distilled.cloud/aws/backup-external";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Appliance } from "./Appliance.ts";

/**
 * `GetAppliance` request with `ApplianceArn` injected from the bound {@link Appliance}.
 */
export interface GetApplianceRequest extends Omit<external.GetApplianceInput, "ApplianceArn"> {}

/**
 * Runtime binding for the `GetAppliance` operation (IAM action
 * `backup-external:GetAppliance`).
 *
 * Returns the configuration and status of the bound {@link Appliance}:
 * management status, operation mode, health and software version. Provide the implementation with
 * `Effect.provide(AWS.BackupExternal.GetApplianceHttp)`.
 * ### Appliances
 * **Example:** Check Appliance Health
 * ```typescript
 * const getAppliance = yield* AWS.BackupExternal.GetAppliance(appliance);
 *
 * const { HealthStatus, ApplianceOperationMode } = yield* getAppliance();
 * ```
 *
 * @binding
 */
export interface GetAppliance extends Binding.Service<
  GetAppliance,
  "AWS.BackupExternal.GetAppliance",
  (
    appliance: Appliance,
  ) => Effect.Effect<
    (
      request?: GetApplianceRequest,
    ) => Effect.Effect<external.GetApplianceOutput, external.GetApplianceError>
  >
> {}
export const GetAppliance = Binding.Service<GetAppliance>("AWS.BackupExternal.GetAppliance");
