import {
  makeRpcStub as makeWorkerdRpcStub,
  type RpcStubOptions,
} from "alchemy/Workers/Workerd/RpcStub";
import { isPlaceholderReset } from "./Placeholder.ts";

// The transport-agnostic RPC wire protocol (envelopes, error types, stream
// encode/decode, `asEffectOrStream`, and the plain-`fetch` client/server) now
// lives in `src/Rpc.ts` so non-Cloudflare runtimes (e.g. Containers) can reuse
// it. Re-export it here so existing `Cloudflare.*` consumers keep working.
export * from "alchemy/Rpc";

/**
 * Wrap a Cloudflare service-binding stub (or an `Effect` that resolves
 * to one) into an Effect-typed RPC client. A call answered by the
 * placeholder script a deploy starts objects on is tried again, on a new
 * stub when `renew` gives one.
 */
export const makeRpcStub = <Shape>(
  stubSource: unknown,
  options?: Omit<RpcStubOptions, "stale">,
): Shape => makeWorkerdRpcStub<Shape>(stubSource, { ...options, stale: isPlaceholderReset });

export { bindEffectRpc } from "alchemy/Workers/EffectRpc";
