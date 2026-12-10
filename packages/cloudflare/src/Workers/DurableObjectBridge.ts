import type { DurableObjectExport } from "alchemy/Workers/DurableObject";
import { makeDurableObjectBridge as makeWorkerdBridge } from "alchemy/Workers/Workerd/DurableObjectBridge";
import { takeRpcTraceContext } from "alchemy/Workers/Workerd/RpcTraceContext";
import type { DurableObject as DurableObjectClass } from "cloudflare:workers";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import {
  DurableObjectState,
  fromDurableObjectState,
  type NativeDurableObjectState,
} from "./DurableObjectState.ts";
import { getWorkerExport } from "./WorkerBridge.ts";

/**
 * Create a DurableObjectBridge class that proxies RPC method calls through
 * the Effect runtime, encoding success/fail/stream results as RPC envelopes.
 */
export const makeDurableObjectBridge = (
  DurableObject: typeof DurableObjectClass,
  options: {
    entrypoint: Effect.Effect<Record<string, any>>;
    stack: { name: string; stage: string };
  },
) => {
  const bridge = makeWorkerdBridge(DurableObject, {
    getExport: (exportName) => getWorkerExport<DurableObjectExport>({ ...options, exportName }),
    // The native state workerd constructed the object with. `unknown` skips
    // comparing its two declarations, which hangs (see `NativeDurableObjectState`).
    services: (state) =>
      Context.make(
        DurableObjectState,
        fromDurableObjectState(state as unknown as NativeDurableObjectState),
      ) as Context.Context<never>,
    // A stub appends the caller's trace context; one from an older deploy
    // doesn't, and its call starts a trace of its own.
    rpcArgs: takeRpcTraceContext,
  });
  // Cloudflare's native RPC requires methods to exist on the Durable Object
  // instance. The proxy dispatch mode only synthesizes methods from its `get`
  // trap, which Cloudflare may reject as an unimplemented RPC method. Static
  // dispatch materializes the Effect shape onto the instance after it builds.
  return (className: string) => bridge(className, { dispatch: "static" });
};
