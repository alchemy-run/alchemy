import type * as cf from "@cloudflare/workers-types";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { runInBackground } from "alchemy/Workers/EventLifetime";
import type { EventHandlerMethod } from "alchemy/Workers/Workerd/WorkerEvent";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { Fetcher } from "../Fetcher.ts";
import { resolveAccessContext, type WorkerExecutionContextAccess } from "./WorkerAccess.ts";

export const WorkerTypeId = "Cloudflare.Worker";
export type WorkerTypeId = typeof WorkerTypeId;

export { WorkerEnvironment } from "alchemy/Workers/WorkerEnvironment";

export class CachePurgeError extends Data.TaggedError("CachePurgeError")<{
  message: string;
  cause?: unknown;
}> {}

/**
 * Effect-native view of the Workers Cache runtime API on the execution
 * context (`ctx.cache`). Only available when the Worker has Workers Cache
 * enabled (the `cache` prop or `yield* Cloudflare.cache()`).
 */
export interface WorkerExecutionContextCache {
  /**
   * Purge cached responses by `Cache-Tag`, path prefix, or everything.
   */
  purge(
    options: cf.CachePurgeOptions,
  ): Effect.Effect<cf.CachePurgeResult, CachePurgeError, RuntimeContext>;
}

export {
  EntrypointUnavailableError,
  getLoopbackEntrypoint,
  makeEntrypointExports,
  type EntrypointExports,
  type EntrypointOptions,
} from "alchemy/Workers/Workerd/Entrypoints";
import {
  getLoopbackEntrypoint,
  makeEntrypointExports,
  type EntrypointExports,
  type EntrypointUnavailableError,
} from "alchemy/Workers/Workerd/Entrypoints";

/**
 * The shape of {@link WorkerExecutionContext}.
 */
export interface WorkerExecutionContextService {
  /**
   * Run an Effect in the background without blocking the response, keeping
   * the Worker alive until it settles. The Effect runs with the caller's
   * full context (services, tracing), and the resulting promise is
   * registered with workerd's `ctx.waitUntil`.
   *
   * `Cloudflare.waitUntil` is shorthand that skips yielding the context
   * first:
   *
   * ```typescript
   * yield* Cloudflare.waitUntil(writeAuditLog(event));
   * // same as
   * yield* (yield* Cloudflare.WorkerExecutionContext).waitUntil(writeAuditLog(event));
   * ```
   */
  waitUntil<A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<void, never, R | RuntimeContext>;
  /**
   * Forward the request to the origin if the Worker throws an unhandled
   * exception, instead of returning an error page.
   */
  passThroughOnException(): Effect.Effect<void, never, RuntimeContext>;
  /**
   * The Workers Cache runtime API (`ctx.cache`).
   */
  readonly cache: WorkerExecutionContextCache;
  /**
   * The Cloudflare Access context for the current request (`ctx.access`),
   * or `undefined` when the request did not pass through Access. Under
   * `alchemy dev` the Worker's `dev.access` config simulates it.
   */
  readonly access: Effect.Effect<WorkerExecutionContextAccess | undefined, never, RuntimeContext>;
  /**
   * The properties this invocation was called with (`ctx.props`): the
   * `props` of the service binding or loopback stub the caller went
   * through, e.g. `Cloudflare.WorkerEntrypoint(worker, { props })` or
   * {@link exports}. An empty object for an external request.
   */
  readonly props: Effect.Effect<Record<string, unknown>, never, RuntimeContext>;
  /**
   * This Worker's own entrypoints (workerd's `ctx.exports`):
   * `yield* ctx.exports.default({ props })` mints a stub to the Worker's
   * own Effect handlers that delivers `props` as the target's `ctx.props`;
   * `ctx.exports.Name(...)` targets a named `WorkerEntrypoint`. The
   * {@link Fetcher} can be passed to APIs that route traffic to a Worker
   * entrypoint, such as a container's `interceptOutboundHttps` or a
   * dynamic Worker's `globalOutbound`; its `raw` is the native `Fetcher`.
   */
  readonly exports: EntrypointExports;
  /**
   * The `env` this event was delivered with. `WorkerEnvironment` holds the
   * `env` the Worker was built with, which is the same record except for
   * values Cloudflare sets per invocation: the outbound values of a Workers
   * for Platforms dispatch, read with
   * `Cloudflare.WorkersForPlatforms.OutboundParameters`.
   */
  readonly env: Effect.Effect<Record<string, unknown>, never, RuntimeContext>;
  /**
   * The raw workerd ExecutionContext, for interop with async APIs.
   */
  readonly raw: cf.ExecutionContext;
}

/**
 * The workerd `ExecutionContext` of the current event.
 *
 * A `Context.Reference`: the Worker's init phase (plan and runtime module
 * init) never stores it, so yielding it there returns
 * {@link deferredExecutionContext}, whose methods resolve the live per-event
 * context when run inside a handler. Because init never stores the key, a
 * context captured at init (e.g. by `HttpApiBuilder.group`, which re-provides
 * its build-time context over each handler) can't shadow the per-event one
 * the bridge provides.
 */
export const WorkerExecutionContext = Context.Reference<WorkerExecutionContextService>(
  "Cloudflare.Workers.WorkerExecutionContext",
  { defaultValue: () => deferredExecutionContext },
);
export type WorkerExecutionContext = typeof WorkerExecutionContext;

export { EventLifetime, makeEventLifetime, runInBackground } from "alchemy/Workers/EventLifetime";

export const fromExecutionContext = (
  ctx: cf.ExecutionContext,
  env?: Record<string, unknown>,
): WorkerExecutionContextService => ({
  raw: ctx,
  env: Effect.sync(() => env ?? {}),
  access: Effect.sync(() => resolveAccessContext(ctx, env)),
  props: Effect.sync(() => (ctx.props as Record<string, unknown> | undefined) ?? {}),
  exports: makeEntrypointExports((name, options) =>
    getLoopbackEntrypoint(ctx.exports, name, options),
  ),
  waitUntil: (effect) => runInBackground(effect, (promise) => ctx.waitUntil(promise)),
  passThroughOnException: () => Effect.sync(() => ctx.passThroughOnException()),
  cache: {
    purge: (options) =>
      ctx.cache
        ? Effect.tryPromise({
            try: () => ctx.cache!.purge(options),
            catch: (cause) =>
              new CachePurgeError({
                message: cause instanceof Error ? cause.message : "Unknown cache purge error",
                cause,
              }),
          })
        : Effect.fail(
            new CachePurgeError({
              message:
                "ctx.cache is not available — enable Workers Cache on this " +
                "Worker (the `cache` prop or `yield* Cloudflare.cache()`) " +
                "and note it is not supported in local dev.",
            }),
          ),
  },
});

/**
 * A {@link WorkerExecutionContext} whose methods resolve the live per-event
 * context from the calling fiber at call time. The reference's default, so
 * the service can be yielded and closed over in the Worker's top-level
 * closure; every method is colored with
 * `RuntimeContext`, so it can only be *run* inside a handler, where the
 * bridge provides the real per-event context that these methods defer to.
 */
export const deferredExecutionContext: WorkerExecutionContextService = {
  get raw(): cf.ExecutionContext {
    throw new Error("WorkerExecutionContext.raw is only available inside a request handler");
  },
  waitUntil: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    liveExecutionContext.pipe(Effect.flatMap((live) => live.waitUntil(effect))) as Effect.Effect<
      void,
      never,
      R | RuntimeContext
    >,
  passThroughOnException: () =>
    liveExecutionContext.pipe(
      Effect.flatMap((live) => live.passThroughOnException()),
    ) as Effect.Effect<void, never, RuntimeContext>,
  cache: {
    purge: (options) =>
      liveExecutionContext.pipe(
        Effect.flatMap((live) => live.cache.purge(options)),
      ) as Effect.Effect<cf.CachePurgeResult, CachePurgeError, RuntimeContext>,
  },
  exports: makeEntrypointExports(
    (name, options) =>
      liveExecutionContext.pipe(
        Effect.flatMap((live) => live.exports[name](options)),
      ) as Effect.Effect<Fetcher, EntrypointUnavailableError, RuntimeContext>,
  ),
  get env() {
    return liveExecutionContext.pipe(Effect.flatMap((live) => live.env)) as Effect.Effect<
      Record<string, unknown>,
      never,
      RuntimeContext
    >;
  },
  get props() {
    return liveExecutionContext.pipe(Effect.flatMap((live) => live.props)) as Effect.Effect<
      Record<string, unknown>,
      never,
      RuntimeContext
    >;
  },
  // A getter so this module-level literal doesn't eagerly reference
  // `liveExecutionContext` before its declaration below.
  get access() {
    return liveExecutionContext.pipe(Effect.flatMap((live) => live.access)) as Effect.Effect<
      WorkerExecutionContextAccess | undefined,
      never,
      RuntimeContext
    >;
  },
};

const liveExecutionContext = WorkerExecutionContext.pipe(
  Effect.flatMap((live) =>
    live === deferredExecutionContext
      ? Effect.die(new Error("WorkerExecutionContext can only be used inside a request handler"))
      : Effect.succeed(live),
  ),
);

/**
 * Run an Effect in the background without blocking the response, keeping the
 * Worker alive until it settles. Shorthand for
 * `(yield* WorkerExecutionContext).waitUntil(effect)`.
 *
 * @example
 * ```typescript
 * fetch: Effect.gen(function* () {
 *   yield* Cloudflare.waitUntil(writeAuditLog(event));
 *   return HttpServerResponse.text("accepted", { status: 202 });
 * }),
 * ```
 */
export const waitUntil = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<void, never, R | RuntimeContext> =>
  WorkerExecutionContext.pipe(Effect.flatMap((ctx) => ctx.waitUntil(effect)));

export {
  EventHandlerMethods,
  ExportedHandlerMethods,
  isEventHandlerMethod,
  isExportedHandlerMethod,
  isWorkerEvent,
  type EventHandlerMethod,
  type ExportedHandlerMethod,
  type WorkerEvent,
} from "alchemy/Workers/Workerd/WorkerEvent";

/**
 * A Worker's shape as its callers see it: without the event handlers
 * (`scheduled`, `email`, `queue`, …), which handle events rather than RPC
 * calls, and without the shape's string index signature, so only the
 * members the Worker returns are callable.
 */
export type RpcMethods<Shape> = {
  [
    K in keyof Shape as string extends K
      ? never
      : number extends K
        ? never
        : K extends EventHandlerMethod
          ? never
          : K
  ]: Shape[K];
};
