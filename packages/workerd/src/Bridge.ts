/**
 * Runtime bridge factories, imported by the entry a pool generates for
 * each Worker. This module must not reach resource providers or pool code.
 */
export { makeDurableObjectBridge } from "./DurableObjectBridge.ts";
export { makeWorkerBridge } from "./WorkerBridge.ts";
export { withSqlMigrations } from "@alchemy.run/sql/Migrations/EmbeddedEntrypoint";

import { makeWorkflowBridgeWith } from "alchemy/Workers/Workerd/WorkflowBridge";
import { getWorkerExport } from "./WorkerBridge.ts";

/** Makes the `WorkflowEntrypoint` class a Worker's bundle exports for each Workflow it hosts. */
export const makeWorkflowBridge = makeWorkflowBridgeWith(getWorkerExport);
