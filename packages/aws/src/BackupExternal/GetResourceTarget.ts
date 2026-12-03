import type * as external from "@distilled.cloud/aws/backup-external";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";

/**
 * Runtime binding for the `GetResourceTarget` operation (IAM action
 * `backup-external:GetResourceTarget`).
 *
 * Returns the configuration, metadata and status of one resource target.
 * Resource targets are discovered at run time, so the grant covers every
 * resource target in the account. Provide the implementation with
 * `Effect.provide(AWS.BackupExternal.GetResourceTargetHttp)`.
 * ### Resource Targets
 * **Example:** Read A Resource Target
 * ```typescript
 * const getResourceTarget = yield* AWS.BackupExternal.GetResourceTarget();
 *
 * const target = yield* getResourceTarget({ Arn: targetArn });
 * yield* Effect.log(`${target.ExternalName}: ${target.Status}`);
 * ```
 *
 * @binding
 */
export interface GetResourceTarget extends Binding.Service<
  GetResourceTarget,
  "AWS.BackupExternal.GetResourceTarget",
  () => Effect.Effect<
    (
      request: external.GetResourceTargetInput,
    ) => Effect.Effect<external.GetResourceTargetOutput, external.GetResourceTargetError>
  >
> {}
export const GetResourceTarget = Binding.Service<GetResourceTarget>(
  "AWS.BackupExternal.GetResourceTarget",
);
