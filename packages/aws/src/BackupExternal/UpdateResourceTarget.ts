import type * as external from "@distilled.cloud/aws/backup-external";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";

/**
 * Runtime binding for the `UpdateResourceTarget` operation (IAM action
 * `backup-external:UpdateResourceTarget`).
 *
 * Renames a resource target or overrides the backup configuration it
 * inherits from its resource provider. Resource targets are discovered at
 * run time, so the grant covers every resource target in the account. Provide the implementation with
 * `Effect.provide(AWS.BackupExternal.UpdateResourceTargetHttp)`.
 * ### Resource Targets
 * **Example:** Override A Target's Backup Configuration
 * ```typescript
 * const updateResourceTarget = yield* AWS.BackupExternal.UpdateResourceTarget();
 *
 * yield* updateResourceTarget({
 *   Arn: targetArn,
 *   TargetConfigurationSource: "TARGET",
 *   TargetConfiguration: { VmwareVm: { BackupConsistency: "CRASH_CONSISTENT" } },
 * });
 * ```
 *
 * @binding
 */
export interface UpdateResourceTarget extends Binding.Service<
  UpdateResourceTarget,
  "AWS.BackupExternal.UpdateResourceTarget",
  () => Effect.Effect<
    (
      request: external.UpdateResourceTargetInput,
    ) => Effect.Effect<external.UpdateResourceTargetOutput, external.UpdateResourceTargetError>
  >
> {}
export const UpdateResourceTarget = Binding.Service<UpdateResourceTarget>(
  "AWS.BackupExternal.UpdateResourceTarget",
);
