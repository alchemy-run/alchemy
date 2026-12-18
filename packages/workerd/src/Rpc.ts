import {
  makeRpcStub as makeWorkerdRpcStub,
  type RpcStubOptions,
} from "alchemy/Workers/Workerd/RpcStub";

export * from "alchemy/Rpc";
export { bindEffectRpc } from "alchemy/Workers/EffectRpc";

/**
 * workerd's message for a call whose target instance stopped while the call
 * was on its way: the object is on another instance now, and a new stub
 * finds it there.
 */
const isMoved = (cause: unknown) =>
  typeof cause === "object" &&
  cause !== null &&
  (cause as { retryable?: unknown }).retryable === true;

/**
 * Wrap a workerd stub (a service binding's, or a Durable Object's) into an
 * Effect RPC client. In a cluster, a call can fail once, as retryable, when
 * the instance that ran its target stops: it is tried again on a new stub
 * when `renew` gives one.
 */
export const makeRpcStub = <Shape>(
  stubSource: unknown,
  options?: Omit<RpcStubOptions, "stale">,
): Shape => makeWorkerdRpcStub<Shape>(stubSource, { ...options, stale: isMoved });
