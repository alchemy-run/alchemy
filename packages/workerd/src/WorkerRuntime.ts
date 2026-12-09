import type * as cf from "@cloudflare/workers-types";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { runInBackground } from "alchemy/Workers/EventLifetime";
import {
  getLoopbackEntrypoint,
  makeEntrypointExports,
  type EntrypointExports,
} from "alchemy/Workers/Workerd/Entrypoints";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export const WorkerTypeId = "Workerd.Worker";
export type WorkerTypeId = typeof WorkerTypeId;

export { WorkerEnvironment } from "alchemy/Workers/WorkerEnvironment";
export { EventLifetime, makeEventLifetime, runInBackground } from "alchemy/Workers/EventLifetime";
export {
  EntrypointUnavailableError,
  type EntrypointExports,
  type EntrypointOptions,
} from "alchemy/Workers/Workerd/Entrypoints";
export {
  ExportedHandlerMethods,
  isWorkerEvent,
  type WorkerEvent,
} from "alchemy/Workers/Workerd/WorkerEvent";

/** The Effect view of workerd's `ExecutionContext` for the event being handled. */
export interface WorkerExecutionContextService {
  /**
   * Keep the event alive until `effect` settles, after the response is
   * sent. An instance that stops waits for it, up to its stop timeout.
   */
  waitUntil<A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<void, never, R | RuntimeContext>;
  /** The `props` the caller's service binding or loopback stub was made with. */
  readonly props: Effect.Effect<Record<string, unknown>, never, RuntimeContext>;
  /**
   * This Worker's own entrypoints (workerd's `ctx.exports`):
   * `yield* ctx.exports.default({ props })` is a stub to this Worker's own
   * handlers that delivers `props` as the target's `ctx.props`.
   */
  readonly exports: EntrypointExports;
  /** The Worker's `env`, as workerd hands it to the event. */
  readonly env: Effect.Effect<Record<string, unknown>, never, RuntimeContext>;
  /** workerd's own `ExecutionContext`. */
  readonly raw: cf.ExecutionContext;
}

/**
 * The execution context of the event being handled. Read it inside a
 * handler: outside one there is no event, and its members die.
 */
export const WorkerExecutionContext = Context.Reference<WorkerExecutionContextService>(
  "Workerd.WorkerExecutionContext",
  { defaultValue: () => deferredExecutionContext },
);
export type WorkerExecutionContext = typeof WorkerExecutionContext;

export const fromExecutionContext = (
  ctx: cf.ExecutionContext,
  env?: Record<string, unknown>,
): WorkerExecutionContextService => ({
  raw: ctx,
  env: Effect.sync(() => env ?? {}),
  props: Effect.sync(() => (ctx.props as Record<string, unknown> | undefined) ?? {}),
  exports: makeEntrypointExports((name, options) =>
    getLoopbackEntrypoint(ctx.exports, name, options),
  ),
  waitUntil: (effect) => runInBackground(effect, (promise) => ctx.waitUntil(promise)),
});

const live = Effect.suspend(() =>
  WorkerExecutionContext.pipe(
    Effect.flatMap((current) =>
      current === deferredExecutionContext
        ? Effect.die(new Error("WorkerExecutionContext can only be used inside a request handler"))
        : Effect.succeed(current),
    ),
  ),
);

const deferredExecutionContext: WorkerExecutionContextService = {
  get raw(): cf.ExecutionContext {
    throw new Error("WorkerExecutionContext.raw is only available inside a request handler");
  },
  waitUntil: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    live.pipe(Effect.flatMap((current) => current.waitUntil(effect))),
  exports: makeEntrypointExports((name, options) =>
    live.pipe(Effect.flatMap((current) => current.exports[name]!(options))),
  ),
  get env() {
    return live.pipe(Effect.flatMap((current) => current.env));
  },
  get props() {
    return live.pipe(Effect.flatMap((current) => current.props));
  },
};

/** Keep the current event alive until `effect` settles. See {@link WorkerExecutionContextService}. */
export const waitUntil = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<void, never, R | RuntimeContext> =>
  WorkerExecutionContext.pipe(Effect.flatMap((ctx) => ctx.waitUntil(effect)));
