import { makeWorkflowBridgeWith, wrapWorkflowStep } from "alchemy/Workers/Workerd/WorkflowBridge";
import { getWorkerExport } from "../Workers/WorkerBridge.ts";

export { wrapWorkflowStep };

/**
 * Create a WorkflowBridge class that extends `WorkflowEntrypoint` and
 * runs a Workflow's Effect body on Cloudflare's native Workflows engine.
 */
export const makeWorkflowBridge = makeWorkflowBridgeWith(getWorkerExport);
