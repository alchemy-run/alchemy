import { RuntimeContext } from "alchemy/RuntimeContext";
import {
  getWorkerExport as getSharedWorkerExport,
  type Pin,
  type WorkerBuild as SharedWorkerBuild,
} from "alchemy/Workers/Worker";
import {
  makeWorkerBridge as makeWorkerdWorkerBridge,
  workerdBuildOptions,
  type WorkerdEntrypointClass,
} from "alchemy/Workers/Workerd/WorkerBridge";
import * as Layer from "effect/Layer";
import {
  ExportedHandlerMethods,
  WorkerExecutionContext,
  fromExecutionContext,
} from "./WorkerRuntime.ts";
import type { WorkerRuntimeContext } from "./WorkerRuntimeContext.ts";

export { handleRpcExit } from "alchemy/Workers/Worker";

export type WorkerBuild<Export = any> = SharedWorkerBuild<Export, WorkerRuntimeContext>;

/** Makes the `WorkerEntrypoint` class a Worker's bundle exports as its default. */
export const makeWorkerBridge = (
  Base: WorkerdEntrypointClass,
  { stack, entrypoint }: { stack: { name: string; stage: string }; entrypoint: any },
) =>
  makeWorkerdWorkerBridge<WorkerRuntimeContext>(Base, {
    entrypoint,
    stack,
    buildOptions: workerdBuildOptions,
    handlers: ExportedHandlerMethods,
    services: (ctx, env, built) =>
      Layer.mergeAll(
        Layer.succeed(WorkerExecutionContext, fromExecutionContext(ctx, env)),
        Layer.succeed(RuntimeContext, built.runtimeContext),
      ),
  });

export const getWorkerExport = <Export = any>(options: {
  entrypoint: any;
  stack: { name: string; stage: string };
  exportName: string;
}): { build: (pin: Pin) => Promise<WorkerBuild<Export>> } =>
  getSharedWorkerExport<Export, WorkerRuntimeContext>(options, workerdBuildOptions);
