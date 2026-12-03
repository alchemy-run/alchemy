import type * as external from "@distilled.cloud/aws/backup-external";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";

/**
 * Runtime binding for the `DeleteResourceTarget` operation (IAM action
 * `backup-external:DeleteResourceTarget`).
 *
 * Deletes a resource target, for example one its source no longer reports.
 * Resource targets are discovered at run time, so the grant covers every
 * resource target in the account. Provide the implementation with
 * `Effect.provide(AWS.BackupExternal.DeleteResourceTargetHttp)`.
 * ### Resource Targets
 * **Example:** Delete A Target That Is Gone
 * ```typescript
 * const deleteResourceTarget = yield* AWS.BackupExternal.DeleteResourceTarget();
 *
 * yield* deleteResourceTarget({ Arn: targetArn });
 * ```
 *
 * @binding
 */
export interface DeleteResourceTarget extends Binding.Service<
  DeleteResourceTarget,
  "AWS.BackupExternal.DeleteResourceTarget",
  () => Effect.Effect<
    (
      request: external.DeleteResourceTargetInput,
    ) => Effect.Effect<external.DeleteResourceTargetOutput, external.DeleteResourceTargetError>
  >
> {}
export const DeleteResourceTarget = Binding.Service<DeleteResourceTarget>(
  "AWS.BackupExternal.DeleteResourceTarget",
);
