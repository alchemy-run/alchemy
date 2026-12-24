import type * as external from "@distilled.cloud/aws/backup-external";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Appliance } from "./Appliance.ts";

/**
 * `ListDisks` request with `ApplianceArn` injected from the bound {@link Appliance}.
 */
export interface ListDisksRequest extends Omit<external.ListDisksInput, "ApplianceArn"> {}

/**
 * Runtime binding for the `ListDisks` operation (IAM action
 * `backup-external:ListDisks`).
 *
 * Lists the disks attached to one node of the bound {@link Appliance}, and
 * whether each is already associated as data or metadata storage. Provide the implementation with
 * `Effect.provide(AWS.BackupExternal.ListDisksHttp)`.
 * ### Nodes
 * **Example:** List The Disks Of A Node
 * ```typescript
 * const listDisks = yield* AWS.BackupExternal.ListDisks(appliance);
 *
 * const { Disks } = yield* listDisks({ NodeArn: nodeArn });
 * const free = Disks.filter((disk) => disk.Status === "AVAILABLE");
 * ```
 *
 * @binding
 */
export interface ListDisks extends Binding.Service<
  ListDisks,
  "AWS.BackupExternal.ListDisks",
  (
    appliance: Appliance,
  ) => Effect.Effect<
    (request: ListDisksRequest) => Effect.Effect<external.ListDisksOutput, external.ListDisksError>
  >
> {}
export const ListDisks = Binding.Service<ListDisks>("AWS.BackupExternal.ListDisks");
