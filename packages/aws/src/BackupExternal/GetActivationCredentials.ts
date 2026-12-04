import type * as external from "@distilled.cloud/aws/backup-external";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Appliance } from "./Appliance.ts";

/**
 * `GetActivationCredentials` request with `ApplianceArn` injected from the bound {@link Appliance}.
 */
export interface GetActivationCredentialsRequest extends Omit<
  external.GetActivationCredentialsInput,
  "ApplianceArn"
> {}

/**
 * Runtime binding for the `GetActivationCredentials` operation (IAM action
 * `backup-external:GetActivationCredentials`).
 *
 * Returns a fresh activation token for the bound {@link Appliance}, with the
 * image to deploy it from. Activation tokens expire, so automation that
 * boots an appliance image reads one just before it is needed. Provide the implementation with
 * `Effect.provide(AWS.BackupExternal.GetActivationCredentialsHttp)`.
 * ### Activating an Appliance
 * **Example:** Read A Fresh Activation Token
 * ```typescript
 * const getActivationCredentials =
 *   yield* AWS.BackupExternal.GetActivationCredentials(appliance);
 *
 * const { ActivationToken, ActivationTokenExpiresAt } = yield* getActivationCredentials();
 * ```
 *
 * @binding
 */
export interface GetActivationCredentials extends Binding.Service<
  GetActivationCredentials,
  "AWS.BackupExternal.GetActivationCredentials",
  (
    appliance: Appliance,
  ) => Effect.Effect<
    (
      request?: GetActivationCredentialsRequest,
    ) => Effect.Effect<
      external.GetActivationCredentialsOutput,
      external.GetActivationCredentialsError
    >
  >
> {}
export const GetActivationCredentials = Binding.Service<GetActivationCredentials>(
  "AWS.BackupExternal.GetActivationCredentials",
);
