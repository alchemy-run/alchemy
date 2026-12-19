import type { DurableObjectExport } from "alchemy/Workers/DurableObject";
import {
  makeDurableObjectBridge as makeWorkerdBridge,
  type WorkerdDurableObjectClass,
} from "alchemy/Workers/Workerd/DurableObjectBridge";
import { takeRpcTraceContext } from "alchemy/Workers/Workerd/RpcTraceContext";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import {
  DurableObjectState,
  fromDurableObjectState,
  type NativeDurableObjectState,
} from "./DurableObjectState.ts";
import { getWorkerExport } from "./WorkerBridge.ts";

/**
 * Makes the class a Worker's bundle exports for each Durable Object class
 * it hosts: it runs the class's instance Effect, and its RPC methods
 * through the Effect runtime.
 */
export const makeDurableObjectBridge = (
  DurableObject: WorkerdDurableObjectClass,
  options: {
    entrypoint: Effect.Effect<Record<string, any>>;
    stack: { name: string; stage: string };
  },
) => {
  const bridge = makeWorkerdBridge(DurableObject, {
    getExport: (exportName) => getWorkerExport<DurableObjectExport>({ ...options, exportName }),
    services: (state) =>
      Context.make(
        DurableObjectState,
        fromDurableObjectState(state as unknown as NativeDurableObjectState),
      ) as Context.Context<never>,
    // A stub appends the caller's trace context.
    rpcArgs: takeRpcTraceContext,
  });
  return (className: string) => bridge(className);
};
