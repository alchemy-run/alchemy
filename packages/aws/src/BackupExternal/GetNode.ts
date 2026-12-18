import type * as external from "@distilled.cloud/aws/backup-external";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Appliance } from "./Appliance.ts";

/**
 * `GetNode` request with `ApplianceArn` injected from the bound {@link Appliance}.
 */
export interface GetNodeRequest extends Omit<external.GetNodeInput, "ApplianceArn"> {}

/**
 * Runtime binding for the `GetNode` operation (IAM action
 * `backup-external:GetNode`).
 *
 * Returns one node of the bound {@link Appliance}: its IP address, status,
 * health and software version. Provide the implementation with
 * `Effect.provide(AWS.BackupExternal.GetNodeHttp)`.
 * ### Nodes
 * **Example:** Read A Node
 * ```typescript
 * const getNode = yield* AWS.BackupExternal.GetNode(appliance);
 *
 * const node = yield* getNode({ NodeArn: nodeArn });
 * yield* Effect.log(`${node.IpAddress}: ${node.HealthStatus}`);
 * ```
 *
 * @binding
 */
export interface GetNode extends Binding.Service<
  GetNode,
  "AWS.BackupExternal.GetNode",
  (
    appliance: Appliance,
  ) => Effect.Effect<
    (request: GetNodeRequest) => Effect.Effect<external.GetNodeOutput, external.GetNodeError>
  >
> {}
export const GetNode = Binding.Service<GetNode>("AWS.BackupExternal.GetNode");
