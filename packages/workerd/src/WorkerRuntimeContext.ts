import type { DurableObjectExport } from "alchemy/Workers/DurableObject";
import {
  makeWorkerRuntimeContext as makeWorkerdRuntimeContext,
  type WorkerRuntimeContext,
} from "alchemy/Workers/Workerd/WorkerRuntimeContext";
import { WorkerExecutionContext, WorkerTypeId } from "./WorkerRuntime.ts";

export type { WorkerRuntimeContext } from "alchemy/Workers/Workerd/WorkerRuntimeContext";

/** What a class or capture puts on its Worker's bundle. */
export type WorkerExport = DurableObjectExport | { readonly kind: string };

export const makeWorkerRuntimeContext = (id: string): WorkerRuntimeContext =>
  makeWorkerdRuntimeContext(id, {
    type: WorkerTypeId,
    eventServices: [WorkerExecutionContext],
  });
