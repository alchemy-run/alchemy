import type * as external from "@distilled.cloud/aws/backup-external";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Appliance } from "./Appliance.ts";

/**
 * `AssociateDisk` request with `ApplianceArn` injected from the bound {@link Appliance}.
 */
export interface AssociateDiskRequest extends Omit<external.AssociateDiskInput, "ApplianceArn"> {}

/**
 * Runtime binding for the `AssociateDisk` operation (IAM action
 * `backup-external:AssociateDisk`).
 *
 * Gives a disk attached to a node of the bound {@link Appliance} to the
 * appliance, as data or metadata storage. Provide the implementation with
 * `Effect.provide(AWS.BackupExternal.AssociateDiskHttp)`.
 * ### Nodes
 * **Example:** Add A Data Disk
 * ```typescript
 * const associateDisk = yield* AWS.BackupExternal.AssociateDisk(appliance);
 *
 * yield* associateDisk({
 *   NodeArn: nodeArn,
 *   DiskIdentifier: disk.DiskIdentifier,
 *   DiskType: "DATA",
 * });
 * ```
 *
 * @binding
 */
export interface AssociateDisk extends Binding.Service<
  AssociateDisk,
  "AWS.BackupExternal.AssociateDisk",
  (
    appliance: Appliance,
  ) => Effect.Effect<
    (
      request: AssociateDiskRequest,
    ) => Effect.Effect<external.AssociateDiskOutput, external.AssociateDiskError>
  >
> {}
export const AssociateDisk = Binding.Service<AssociateDisk>("AWS.BackupExternal.AssociateDisk");
