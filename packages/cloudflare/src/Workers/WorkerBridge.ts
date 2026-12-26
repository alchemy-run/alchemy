import { RuntimeContext } from "alchemy/RuntimeContext";
import {
  getWorkerExport as getSharedWorkerExport,
  type Pin,
  type SharedBuildOptions,
  type WorkerBuild as SharedWorkerBuild,
} from "alchemy/Workers/Worker";
import type { BridgeObserver } from "alchemy/Workers/WorkerBridge";
import {
  makeEntrypointBridge as makeWorkerdEntrypointBridge,
  makeWorkerBridge as makeWorkerdWorkerBridge,
  workerdBuildOptions,
} from "alchemy/Workers/Workerd/WorkerBridge";
import type { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { CloudflareEnvironment } from "../CloudflareEnvironmentService.ts";
import {
  ExportedHandlerMethods,
  WorkerExecutionContext,
  fromExecutionContext,
} from "./WorkerRuntime.ts";
import type { WorkerRuntimeContext } from "./WorkerRuntimeContext.ts";

export { handleRpcExit } from "alchemy/Workers/Worker";
export type { BridgeObserver, BridgePhase } from "alchemy/Workers/WorkerBridge";

/**
 * The isolate-lifetime artifacts produced by a single layer build: the built
 * service Context, the resolved export for this entrypoint, the user's
 * RPC shape (a thunk — the shape is only populated once `serve` has run),
 * and the telemetry Layer override registered during init (a thunk for the
 * same reason).
 */
export type WorkerBuild<Export = any> = SharedWorkerBuild<Export, WorkerRuntimeContext>;

const buildOptions: SharedBuildOptions = {
  ...workerdBuildOptions,
  extra: (env) =>
    Layer.succeed(
      CloudflareEnvironment,
      // TODO(sam): fix this with maybe a CloudflareAccountId Effect service
      // @ts-expect-error - this is hacky, but we only need and have this property
      Effect.succeed({ account: (env as any).ALCHEMY_CLOUDFLARE_ACCOUNT_ID }),
    ),
};

/**
 * Makes the WorkerEntrypoint class and bridges to Effect fetch and RPC calls.
 * Pass `observe` from a hand-written entry (`isExternal: true`) to trace build
 * and cleanup phases. The generated entry leaves observation off.
 */
export const makeWorkerBridge = (
  Base: typeof WorkerEntrypoint | typeof DurableObject,
  {
    stack,
    entrypoint,
    prewarm,
    observe,
  }: {
    stack: { name: string; stage: string };
    entrypoint: any;
    prewarm?: boolean;
    /** Observe build pins and cleanup synchronously, even after the response. */
    observe?: BridgeObserver;
  },
) =>
  makeWorkerdWorkerBridge<WorkerRuntimeContext>(Base, {
    entrypoint,
    stack,
    prewarm,
    observe,
    buildOptions,
    handlers: ExportedHandlerMethods,
    services: (ctx, env, built) =>
      Layer.mergeAll(
        Layer.succeed(WorkerExecutionContext, fromExecutionContext(ctx as any, env)),
        Layer.succeed(RuntimeContext, built.runtimeContext),
      ),
  });

/**
 * Makes a factory of named `WorkerEntrypoint` classes, one per
 * `Cloudflare.WorkerEntrypoint` the Worker declares: `EntrypointBridge("Gateway")`
 * is the class the generated entry exports as `Gateway`. Each call runs
 * through the same per-event pipeline as the default export (a request
 * scope, telemetry, `WorkerExecutionContext` with this call's `ctx.props`).
 * A hand-written entry (`isExternal: true`) can pass `observe` here to trace
 * calls to its named entrypoints. The generated entry leaves observation off.
 */
export const makeEntrypointBridge = (
  Base: typeof WorkerEntrypoint,
  {
    stack,
    entrypoint,
    observe,
  }: {
    stack: { name: string; stage: string };
    entrypoint: any;
    observe?: BridgeObserver;
  },
) =>
  makeWorkerdEntrypointBridge<WorkerRuntimeContext>(Base, {
    entrypoint,
    stack,
    observe,
    buildOptions,
    services: (ctx, env, built) =>
      Layer.mergeAll(
        Layer.succeed(WorkerExecutionContext, fromExecutionContext(ctx as any, env)),
        Layer.succeed(RuntimeContext, built.runtimeContext),
      ),
  });

export const getWorkerExport = <Export = any>(options: {
  entrypoint: any;
  stack: { name: string; stage: string };
  exportName: string;
}): { build: (pin: Pin) => Promise<WorkerBuild<Export>> } =>
  getSharedWorkerExport<Export, WorkerRuntimeContext>(options, buildOptions);
