import * as Cause from "effect/Cause";
import type * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { isScopeEjected } from "../../Http.ts";
import { RuntimeContext } from "../../RuntimeContext.ts";
import { buildEventTelemetry } from "../../TelemetryRuntime.ts";
import type { Pin, WorkerBuild } from "../Worker.ts";
import {
  makeWorkflowFailureCodec,
  terminalFailureMessage,
  type WorkflowIdentity,
} from "../WorkflowFailure.ts";
import type {
  WorkflowExport,
  WorkflowStepConfig,
  WorkflowStepEvent,
  WorkflowTaskOptions,
} from "./Workflow.ts";
import {
  WorkflowEvent as WorkflowEventService,
  WorkflowStep,
  WorkflowStepContext,
} from "./WorkflowRuntime.ts";

/** The raw value a native `step.do` rejected with, decoded back into a Cause below. */
class NativeStepRejection extends Data.TaggedError("NativeStepRejection")<{
  readonly error: unknown;
}> {}

/**
 * Create a WorkflowBridge class that extends `WorkflowEntrypoint` and
 * delegates the `run(event, step)` call to the Effect-native workflow body
 * registered via `worker.export(...)`.
 *
 * The bridge provides `WorkflowEvent` and `WorkflowStep` as Effect
 * services so the user writes `yield* WorkflowEvent` and `yield* task(...)`
 * instead of receiving callback parameters.
 */
/** Resolves one export of a Worker's entry: each host's own `getWorkerExport`. */
export type GetWorkerExport = <Export>(options: {
  entrypoint: any;
  stack: { name: string; stage: string };
  exportName: string;
}) => { build: (pin: Pin) => Promise<WorkerBuild<Export, any>> };

type WorkflowImpl<Input, Result, E> = (input: Input) => Effect.Effect<Result, E, any>;

/** Makes a host's `makeWorkflowBridge` from how it resolves a Worker's exports. */
export const makeWorkflowBridgeWith =
  (getWorkerExport: GetWorkerExport) =>
  (
    WorkflowEntrypoint: abstract new (
      ctx: unknown,
      env: unknown,
    ) => { run(event: any, step: any): Promise<unknown> },
    {
      entrypoint,
      stack,
    }: { entrypoint: Effect.Effect<Record<string, any>>; stack: { name: string; stage: string } },
  ) =>
  (className: string) => {
    // One isolate-lifetime layer build shared by every instantiation of this
    // workflow class — `build` memoizes the built context.
    const { build } = getWorkerExport<WorkflowExport>({ entrypoint, stack, exportName: className });

    return class WorkflowBridge extends WorkflowEntrypoint {
      readonly build: Promise<{
        readonly context: Context.Context<never>;
        readonly runtimeContext: RuntimeContext["Service"];
        readonly fn: WorkflowImpl<unknown, unknown, unknown>;
        readonly telemetry: () => Layer.Layer<never, any, any> | undefined;
      }>;

      constructor(ctx: unknown, env: unknown) {
        super(ctx, env);

        this.build = build(() => {}).then(({ context, runtimeContext, export: wf, telemetry }) =>
          wf.make(env).pipe(
            Effect.provideContext(context),
            Effect.map((fn) => ({
              context,
              runtimeContext,
              fn: fn as WorkflowImpl<unknown, unknown, unknown>,
              telemetry,
            })),
            Effect.runPromise,
          ),
        );
      }

      async run(event: any, step: any): Promise<unknown> {
        const { context, runtimeContext, fn, telemetry } = await this.build;
        // The run scope owns telemetry and resources outside tasks.
        // Step attempts and rollback handlers use separate scopes.
        const scope = Scope.makeUnsafe();
        const exit = await Effect.runPromiseExit(
          fn(event.payload).pipe(
            Effect.provide(
              Layer.mergeAll(
                Layer.succeed(WorkflowEventService, wrapWorkflowEvent(event)),
                Layer.succeed(
                  WorkflowStep,
                  wrapWorkflowStep(step, {
                    workflow: JSON.stringify([
                      stack.name,
                      stack.stage,
                      className,
                      event.workflowName ?? "",
                    ]),
                    instanceId: event.instanceId,
                  }),
                ),
                Layer.succeed(Scope.Scope, scope),
                Layer.succeed(RuntimeContext, runtimeContext),
                // The configured telemetry exporters, attached to the run's
                // scope by `buildEventTelemetry` so buffered telemetry
                // flushes when the scope closes at the end of the
                // run-invocation.
                Layer.effectContext(buildEventTelemetry(context, scope, telemetry())),
              ).pipe(Layer.provideMerge(Layer.succeedContext(context))),
            ),
          ) as Effect.Effect<unknown, unknown>,
        );
        // Settle the run's resources with its real exit, unless a binding
        // ejected the scope to outlive the invocation. The workflow runtime has
        // no `waitUntil` to detach cleanup to, so close inline — a failing
        // finalizer (e.g. a pg pool `end()` on a dropped connection) is logged
        // and ignored so it can't mask the run's outcome.
        if (!isScopeEjected(scope)) {
          await Scope.close(scope, exit).pipe(
            Effect.ignoreCause({ log: "Warn", message: "Workflow run scope close failed" }),
            Effect.runPromise,
          );
        }
        if (Exit.isSuccess(exit)) {
          return exit.value;
        }
        throw Cause.squash(exit.cause);
      }
    };
  };

const wrapWorkflowEvent = (event: any): WorkflowEventService["Service"] => ({
  payload: event.payload,
  timestamp: event.timestamp instanceof Date ? event.timestamp : new Date(event.timestamp),
  instanceId: event.instanceId ?? "",
  workflowName: event.workflowName ?? "",
  schedule: event.schedule ?? undefined,
});

export const wrapWorkflowStep = (
  step: any,
  identity?: WorkflowIdentity,
): WorkflowStep["Service"] => ({
  do: <T, E>(options: WorkflowTaskOptions<T, any, any, E>): Effect.Effect<T, E> => {
    const { name } = options;
    // `task` provides application services; the bridge supplies attempt-local services.
    const effect = options.effect as Effect.Effect<T, E, WorkflowStepContext | Scope.Scope>;
    const config = definedStepConfig(options);
    const rollbackEffect = options.rollback;
    const rollback = rollbackEffect
      ? {
          // Native compensation may run after this step and the run scope have closed.
          rollback: async (context: any) => {
            const exit = await (
              rollbackEffect({ error: context.error, output: context.output }) as Effect.Effect<
                void,
                unknown,
                Scope.Scope
              >
            ).pipe(Effect.scoped, Effect.runPromiseExit);
            if (Exit.isFailure(exit)) throw await callbackFailure(exit.cause, name, identity);
          },
          rollbackConfig: definedStepConfig(options.rollbackConfig),
        }
      : undefined;
    return Effect.scoped(
      Effect.gen(function* () {
        // Join active callbacks on interruption, without waiting through native retry delays.
        const runPromise = yield* FiberSet.makeRuntimePromise<never, Exit.Exit<T, E>>();
        let failure: { message: string; cause: Cause.Cause<E> } | undefined;
        const callback = async (context: any) => {
          const exit = await runPromise(
            effect.pipe(
              Effect.provideService(WorkflowStepContext, {
                step: context.step,
                attempt: context.attempt,
                config: context.config,
              }),
              Effect.scoped,
              Effect.exit,
            ),
          );
          if (Exit.isSuccess(exit)) return exit.value;
          const error = await callbackFailure(exit.cause, name, identity);
          // Native RPC/storage discard custom fields. Correlate only this invocation's error.
          if (!Cause.hasDies(exit.cause) && !Cause.hasInterrupts(exit.cause)) {
            failure = { message: error.message, cause: exit.cause };
          }
          throw error;
        };
        return yield* Effect.tryPromise<T, NativeStepRejection>({
          try: () => {
            if (config && rollback) return step.do(name, config, callback, rollback);
            if (config) return step.do(name, config, callback);
            if (rollback) return step.do(name, callback, rollback);
            return step.do(name, callback);
          },
          catch: (error) => new NativeStepRejection({ error }),
        }).pipe(
          Effect.catch(({ error }) =>
            failure &&
            error instanceof Error &&
            error.name === "Error" &&
            error.message === failure.message
              ? Effect.failCause(failure.cause)
              : Effect.promise(() => decodeApplicationFailure<E>(error, name, identity)).pipe(
                  Effect.flatMap((cause) => (cause ? Effect.failCause(cause) : Effect.die(error))),
                ),
          ),
        );
      }),
    );
  },
  sleep: (name: string, duration: string | number): Effect.Effect<void> =>
    Effect.promise(() => step.sleep(name, duration)),
  sleepUntil: (name: string, timestamp: Date | number): Effect.Effect<void> =>
    Effect.promise(() => step.sleepUntil(name, timestamp)),
  waitForEvent: <T>(name: string, options: any): Effect.Effect<WorkflowStepEvent<T>> =>
    Effect.promise(() => step.waitForEvent(name, options) as Promise<WorkflowStepEvent<T>>),
});

const terminalFailure = async (message: string): Promise<Error> => {
  const { NonRetryableError } = (await import(
    // @ts-ignore -- a workerd builtin, typed only where `@cloudflare/workers-types` is loaded
    "cloudflare:workflows"
  )) as { NonRetryableError: new (message: string) => Error };
  return new NonRetryableError(terminalFailureMessage(message));
};

const { callbackFailure, decodeApplicationFailure } = makeWorkflowFailureCodec(terminalFailure);

// Own undefined properties overwrite the engine's defaults for steps and rollbacks.
const definedStepConfig = (
  options: WorkflowStepConfig | undefined,
): WorkflowStepConfig | undefined => {
  if (options === undefined) return undefined;
  const config: WorkflowStepConfig = {};
  if (options.retries !== undefined) config.retries = options.retries;
  if (options.timeout !== undefined) config.timeout = options.timeout;
  return Object.keys(config).length > 0 ? config : undefined;
};
