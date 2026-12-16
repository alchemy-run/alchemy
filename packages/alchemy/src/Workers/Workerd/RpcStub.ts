import type * as cf from "@cloudflare/workers-types";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import {
  asEffectOrStream,
  currentRpcMeta,
  decodeRpcResult,
  makeRpcErrorReviver,
  RPC_PROTOCOL_VERSION,
  rpcRequestMethod,
  RpcCallError,
  type RpcErrorClass,
  type RpcRequest,
  withRpcClientSpan,
} from "../../Rpc.ts";
import { isYieldableEffect } from "../../Util/effect.ts";
import { fromCloudflareFetcher } from "./Fetcher.ts";

/** Options for {@link makeRpcStub}. */
export interface RpcStubOptions {
  /**
   * Declared error classes (see {@link RpcErrorClass}): failed method
   * results whose `_tag` matches one are reconstructed as real class
   * instances instead of the plain objects RPC serialization produces.
   */
  readonly errors?: ReadonlyArray<RpcErrorClass> | undefined;
  /**
   * How calls reach the callee:
   *
   * - `"envelope"`: one `~alchemy/rpc/<method>` call carrying the method's
   *   arguments untouched, and the call's metadata (the caller's trace
   *   context). Only for a callee known to run Alchemy's bridge of this
   *   version or later: a Durable Object or Worker built by the same
   *   deploy. A host still on older code (while a deploy or a gradual
   *   rollout is under way) rejects the method as unknown before running
   *   anything; the call is then made `"direct"`, without trace context.
   * - `"direct"`: the method itself, with exactly the caller's arguments
   *   and no metadata, for any other callee (plain JS, another stack, a
   *   script name).
   *
   * @default "direct"
   */
  readonly protocol?: "envelope" | "direct" | undefined;
  /**
   * A new stub for the same target. A stub whose call an object aborted is
   * broken: every later call on it fails at once with the same error,
   * without reaching the object. So a call that failed with a
   * {@link stale} cause is tried again on a new stub.
   */
  readonly renew?: (() => unknown) | undefined;
  /**
   * Whether a failed call's cause means its target was not the deployed
   * code yet (a host's placeholder script), or moved (an instance of a
   * cluster that stopped): the call is tried again, on a renewed stub.
   */
  readonly stale?: ((cause: unknown) => boolean) | undefined;
  /**
   * The service the callee's methods belong to (a Durable Object's class, a
   * Worker's logical id): each call runs in a client span named
   * `<service>/<method>`, or `<method>` without it. The span never carries
   * the method's wire name.
   */
  readonly service?: string | undefined;
}

/**
 * Whether a call failed because the host doesn't serve `~alchemy/rpc/*` yet: an
 * isolate still running a deploy that predates it, which treats the name as
 * an unknown user method. The message is the one every earlier bridge
 * (Durable Object and Worker entrypoint) produces.
 */
const isRequestMethodMissing = (method: string, cause: unknown) =>
  typeof cause === "object" &&
  cause !== null &&
  "message" in cause &&
  typeof cause.message === "string" &&
  cause.message.includes(`Method "${rpcRequestMethod(method)}" not found`);

/**
 * Wrap a workerd service-binding stub (or an `Effect` that resolves
 * to one — useful when the stub depends on a service like
 * `WorkerEnvironment` that's only available at *exec* phase) into an
 * Effect-typed RPC client.
 *
 * `Service.fetch`/`Service.connect` are passed through eagerly when the
 * stub is already resolved; everything else is treated as an RPC method
 * whose dispatch is deferred until call time, so the user effect runs in
 * the right runtime layer (which is what `bindWorker` actually wants —
 * its methods are called at exec, even though it's *defined* at init).
 */
export const makeRpcStub = <Shape>(stubSource: unknown, options?: RpcStubOptions): Shape => {
  const isLazy = isYieldableEffect(stubSource);
  const stale = options?.stale ?? (() => false);
  /** The stub calls go to: replaced when a stale target broke it. */
  let current = stubSource;
  const eagerFetcher = isLazy ? undefined : fromCloudflareFetcher(stubSource as cf.Fetcher);
  const proxyTarget: object = eagerFetcher ?? {};
  const revive = makeRpcErrorReviver(options?.errors);

  return new Proxy(proxyTarget, {
    get: (target: any, prop) => {
      if (!isLazy && prop in target) return target[prop];
      if (typeof prop !== "string" && typeof prop !== "symbol") {
        return target[prop];
      }
      return (...args: any[]) =>
        asEffectOrStream(
          Effect.gen(function* () {
            // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- untyped lazy stub source
            if (isLazy) current = yield* stubSource as Effect.Effect<any>;
            const envelope =
              options?.protocol === "envelope"
                ? ({
                    v: RPC_PROTOCOL_VERSION,
                    method: String(prop),
                    args,
                    meta: yield* currentRpcMeta,
                  } satisfies RpcRequest)
                : undefined;
            const call = (useEnvelope: boolean) =>
              Effect.tryPromise({
                try: () =>
                  useEnvelope
                    ? (current as any)[rpcRequestMethod(String(prop))](envelope)
                    : (current as any)[prop](...args),
                catch: (cause) => new RpcCallError({ method: String(prop), cause }),
              }).pipe(
                Effect.tapError((error) =>
                  Effect.sync(() => {
                    if (options?.renew !== undefined && stale(error.cause)) {
                      current = options.renew();
                    }
                  }),
                ),
                // Right after a deploy, an object can still start on a host's
                // placeholder script, which runs none of the real code and
                // resets itself so the next call gets the deployed code. The
                // new code can take a while to reach every edge: over 35s on a
                // busy account, so the retries span about 90s.
                Effect.retry({
                  while: (error) => stale(error.cause),
                  schedule: Schedule.min([
                    Schedule.exponential("200 millis"),
                    Schedule.spaced("2 seconds"),
                  ]),
                  times: 45,
                }),
              );
            return yield* (
              envelope === undefined
                ? call(false)
                : call(true).pipe(
                    // A host on older code (mid-deploy, or the old side of a
                    // gradual rollout) has no `~alchemy/rpc/*`; it rejected the
                    // call before running anything. Call the method itself, the
                    // form that host speaks: the call succeeds, untraced.
                    Effect.catchIf(
                      (error) => isRequestMethodMissing(String(prop), error.cause),
                      () => call(false),
                    ),
                  )
            ).pipe(Effect.flatMap((value) => decodeRpcResult(value, revive)));
          }).pipe(withRpcClientSpan({ service: options?.service, method: String(prop) })),
        );
    },
  }) as Shape;
};
