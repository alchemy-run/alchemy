import type * as external from "@distilled.cloud/aws/backup-external";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Appliance } from "./Appliance.ts";

/**
 * `VerifyNodes` request with `ApplianceArn` injected from the bound {@link Appliance}.
 */
export interface VerifyNodesRequest extends Omit<external.VerifyNodesInput, "ApplianceArn"> {}

/**
 * Runtime binding for the `VerifyNodes` operation (IAM action
 * `backup-external:VerifyNodes`).
 *
 * Verifies nodes of the bound {@link Appliance} that are
 * `PENDING_VERIFICATION`, so they can join the appliance. Provide the implementation with
 * `Effect.provide(AWS.BackupExternal.VerifyNodesHttp)`.
 * ### Nodes
 * **Example:** Verify The Nodes Waiting To Join
 * ```typescript
 * const listNodes = yield* AWS.BackupExternal.ListNodes(appliance);
 * const verifyNodes = yield* AWS.BackupExternal.VerifyNodes(appliance);
 *
 * const { Nodes } = yield* listNodes();
 * yield* verifyNodes({
 *   NodeArns: Nodes.filter((n) => n.NodeManagementStatus === "PENDING_VERIFICATION").map(
 *     (n) => n.NodeArn,
 *   ),
 * });
 * ```
 *
 * @binding
 */
export interface VerifyNodes extends Binding.Service<
  VerifyNodes,
  "AWS.BackupExternal.VerifyNodes",
  (
    appliance: Appliance,
  ) => Effect.Effect<
    (
      request: VerifyNodesRequest,
    ) => Effect.Effect<external.VerifyNodesOutput, external.VerifyNodesError>
  >
> {}
export const VerifyNodes = Binding.Service<VerifyNodes>("AWS.BackupExternal.VerifyNodes");
