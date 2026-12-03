import type * as external from "@distilled.cloud/aws/backup-external";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";

/**
 * Runtime binding for the `ListResourceTargets` operation (IAM action
 * `backup-external:ListResourceTargets`).
 *
 * Lists the resource targets (the virtual machines, databases and
 * filesystems that resource providers discovered), optionally only those of
 * one resource provider or one target type. Provide the implementation with
 * `Effect.provide(AWS.BackupExternal.ListResourceTargetsHttp)`.
 * ### Resource Targets
 * **Example:** List Discovered Virtual Machines
 * ```typescript
 * const listResourceTargets = yield* AWS.BackupExternal.ListResourceTargets();
 *
 * const { Items } = yield* listResourceTargets({ ResourceTargetType: "VMWARE_VM" });
 * const missing = Items.filter((target) => target.Status === "NOT_FOUND");
 * ```
 *
 * @binding
 */
export interface ListResourceTargets extends Binding.Service<
  ListResourceTargets,
  "AWS.BackupExternal.ListResourceTargets",
  () => Effect.Effect<
    (
      request?: external.ListResourceTargetsInput,
    ) => Effect.Effect<external.ListResourceTargetsOutput, external.ListResourceTargetsError>
  >
> {}
export const ListResourceTargets = Binding.Service<ListResourceTargets>(
  "AWS.BackupExternal.ListResourceTargets",
);
