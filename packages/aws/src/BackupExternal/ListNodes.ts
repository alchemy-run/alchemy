import type * as external from "@distilled.cloud/aws/backup-external";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Appliance } from "./Appliance.ts";

/**
 * `ListNodes` request with `ApplianceArn` injected from the bound {@link Appliance}.
 */
export interface ListNodesRequest extends Omit<external.ListNodesInput, "ApplianceArn"> {}

/**
 * Runtime binding for the `ListNodes` operation (IAM action
 * `backup-external:ListNodes`).
 *
 * Lists the nodes of the bound {@link Appliance} with their management and
 * health status. Provide the implementation with
 * `Effect.provide(AWS.BackupExternal.ListNodesHttp)`.
 * ### Nodes
 * **Example:** List The Nodes Of An Appliance
 * ```typescript
 * const listNodes = yield* AWS.BackupExternal.ListNodes(appliance);
 *
 * const { Nodes } = yield* listNodes();
 * const pending = Nodes.filter((n) => n.NodeManagementStatus === "PENDING_VERIFICATION");
 * ```
 *
 * @binding
 */
export interface ListNodes extends Binding.Service<
  ListNodes,
  "AWS.BackupExternal.ListNodes",
  (
    appliance: Appliance,
  ) => Effect.Effect<
    (request?: ListNodesRequest) => Effect.Effect<external.ListNodesOutput, external.ListNodesError>
  >
> {}
export const ListNodes = Binding.Service<ListNodes>("AWS.BackupExternal.ListNodes");
