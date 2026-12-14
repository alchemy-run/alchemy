/**
 * The parts of a native Workflow every workerd-based host shares: the step
 * primitives a workflow body calls, the client over a workflow binding, and
 * the export a Worker's bundle makes a `WorkflowEntrypoint` class from.
 *
 * @internal
 */
import type * as runtime from "@cloudflare/workers-types";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { Scope } from "effect/Scope";
import * as Stream from "effect/Stream";
import type * as Output from "../../Output.ts";
import { WorkflowStep, WorkflowStepContext } from "./WorkflowRuntime.ts";

export { WorkflowEvent, WorkflowStep, WorkflowStepContext } from "./WorkflowRuntime.ts";

/**
 * Cron trigger metadata on a Workflow instance created by a native
 * `schedules` expression. Mirrors Cloudflare's `event.schedule`.
 */
export interface WorkflowCronSchedule {
  /**
   * The matching cron expression that created this instance.
   */
  cron: string;
  /**
   * The scheduled fire time, milliseconds since the Unix epoch.
   */
  scheduledTime: number;
}

export type WorkflowBackoff = "constant" | "linear" | "exponential";

export interface WorkflowStepConfig {
  retries?: {
    limit: number;
    delay: string | number;
    backoff?: WorkflowBackoff;
  };
  timeout?: string | number;
}

export interface WorkflowStepContextData {
  step: {
    name: string;
    count: number;
  };
  attempt: number;
  config: WorkflowStepConfig;
}

export interface WorkflowRollbackContext<Output = unknown> {
  error: Error;
  output: Output | undefined;
}

export interface WorkflowRollbackOptions<Output = unknown, R = never, E = never> {
  rollback: (context: WorkflowRollbackContext<Output>) => Effect.Effect<void, E, R>;
  rollbackConfig?: WorkflowStepConfig;
}

/**
 * Optional configuration for a `task` step: retry policy, timeout, and a
 * rollback handler with its own retry config.
 */
export interface WorkflowTaskConfig<
  Output = unknown,
  RollbackReq = never,
  RollbackErr = never,
> extends WorkflowStepConfig {
  rollback?: (
    context: WorkflowRollbackContext<Output>,
  ) => Effect.Effect<void, RollbackErr, RollbackReq>;
  rollbackConfig?: WorkflowStepConfig;
}

/**
 * Internal step descriptor passed from `task` to the bridge. Bundles the step
 * name and Effect together with the `WorkflowTaskConfig` fields.
 */
export interface WorkflowTaskOptions<
  Output = unknown,
  R = never,
  RollbackReq = never,
  E = never,
> extends WorkflowTaskConfig<Output, RollbackReq, unknown> {
  name: string;
  effect: Effect.Effect<Output, E, R>;
}

export interface WorkflowWaitForEventOptions {
  type: string;
  timeout?: string | number;
}

/**
 * The event delivered to a `waitForEvent` step. Mirrors the native
 * `WorkflowStepEvent` shape from `cloudflare:workers` 1:1.
 */
export interface WorkflowStepEvent<Payload = unknown> {
  payload: Payload;
  timestamp: Date;
  type: string;
}

type ExcludeWorkflowStepContext<R> = R extends {
  readonly key: "Cloudflare.WorkflowStepContext";
}
  ? never
  : R;

// ---------------------------------------------------------------------------
// User-facing step primitives
// ---------------------------------------------------------------------------

/**
 * Execute a named, durable workflow step. The effect is run inside the
 * Cloudflare step transaction so its result is automatically persisted
 * and replayed on retries.
 *
 * Any services the inner effect requires (e.g. `WorkerEnvironment` from a
 * binding like `kv.put` / `kv.get`) are threaded through automatically by
 * capturing the surrounding workflow body's context and providing it to
 * the inner effect before it runs inside `step.do`.
 *
 * The step name comes first, followed by the Effect. Retry config, timeout,
 * and a rollback handler can be passed in the optional third `options` arg.
 * Each attempt and rollback handler has a fresh Scope; its resources close
 * before that callback completes. Interrupting a task waits for the active
 * attempt's cleanup without waiting for Cloudflare's native retry delays.
 *
 * `Effect.fail` uses the native retry policy. On exhaustion, application failure
 * data is returned in the error channel, including on cached rejection replay.
 * The active invocation retains its original Cause; replay restores serialized
 * tags and fields, not custom prototypes, methods, or object identity.
 * Failure data supports primitives, dense arrays, records, errors, Date, bigint,
 * Uint8Array, ArrayBuffer, Map, and Set, within a 16 KiB encoded / 64-level limit.
 * Functions, symbols, cycles, shared object references, accessors, and unsupported
 * class instances fail explicitly as terminal serialization defects. Error data
 * must form a tree, including objects used as Map keys or Set members.
 * `Effect.die` and `Effect.orDie`
 * stop retries. Native timeout, validation, pause, and abort errors stay defects.
 */
export function task<T, R = never, RollbackReq = never, E = never, RollbackErr = never>(
  name: string,
  effect: Effect.Effect<T, E, R>,
  options?: WorkflowTaskConfig<T, RollbackReq, RollbackErr>,
): Effect.Effect<T, E, WorkflowStep | ExcludeWorkflowStepContext<Exclude<R | RollbackReq, Scope>>> {
  return Effect.gen(function* () {
    const step = yield* WorkflowStep;
    const context = (yield* Effect.context<
      ExcludeWorkflowStepContext<Exclude<R | RollbackReq, Scope>>
    >()).pipe(Context.omit(Scope, WorkflowStepContext));
    const rollbackEffect = options?.rollback;
    return yield* step.do({
      ...options,
      name,
      effect: effect.pipe(Effect.provide(context)),
      rollback: rollbackEffect
        ? (rollbackContext: WorkflowRollbackContext<T>) =>
            rollbackEffect(rollbackContext).pipe(Effect.provide(context))
        : undefined,
    } as WorkflowTaskOptions<T, any, any, E>);
  });
}

/**
 * Pause the workflow for the given duration.
 */
export const sleep = (
  name: string,
  duration: string | number,
): Effect.Effect<void, never, WorkflowStep> =>
  Effect.gen(function* () {
    const step = yield* WorkflowStep;
    yield* step.sleep(name, duration);
  }).pipe(Effect.orDie);

/**
 * Pause the workflow until the given timestamp.
 */
export const sleepUntil = (
  name: string,
  timestamp: Date | number,
): Effect.Effect<void, never, WorkflowStep> =>
  Effect.gen(function* () {
    const step = yield* WorkflowStep;
    yield* step.sleepUntil(name, timestamp);
  }).pipe(Effect.orDie);

/**
 * Pause the workflow until an external event is delivered with
 * `WorkflowInstance.sendEvent`. Resolves with the full
 * {@link WorkflowStepEvent} (`{ payload, timestamp, type }`), exactly like
 * the native `step.waitForEvent`.
 */
export const waitForEvent = <T = unknown>(
  name: string,
  options: WorkflowWaitForEventOptions,
): Effect.Effect<WorkflowStepEvent<T>, never, WorkflowStep> =>
  Effect.gen(function* () {
    const step = yield* WorkflowStep;
    return yield* step.waitForEvent<T>(name, options);
  }).pipe(Effect.orDie);

/**
 * Metadata stored in the worker export map to distinguish workflow exports
 * from durable object exports at bundle-generation time.
 */
export interface WorkflowExport {
  readonly kind: "workflow";
  readonly make: (env: unknown) => Effect.Effect<(input: any) => Effect.Effect<any, unknown, any>>;
}

export const isWorkflowExport = (value: unknown): value is WorkflowExport =>
  typeof value === "object" &&
  value !== null &&
  "kind" in value &&
  (value as any).kind === "workflow";

export type WorkflowBatchDeleteResult = runtime.WorkflowBatchDeleteResult;
export type WorkflowSubscriptionEvent = runtime.WorkflowInstanceEvent;
export type WorkflowInstanceSubscribeOptions = runtime.WorkflowInstanceSubscribeOptions;

/**
 * Handle returned to the caller at deploy/bind time. Allows starting
 * workflow instances and checking their status from the Api layer.
 */
export interface WorkflowHandle<Input = unknown, Result = unknown, Type extends string = string> {
  Type: Type;
  name: string;
  /** Account-global physical Workflow name, for a resource that starts runs through the API. */
  workflowName: Output.Output<string> | string;
  /**
   * Start a workflow instance. Pass payload through `params`; omit `id` to let
   * Cloudflare generate an instance ID.
   */
  create(options?: WorkflowInstanceCreateOptions<Input>): Effect.Effect<WorkflowInstance<Result>>;
  createBatch(
    batch: WorkflowInstanceCreateOptions<Input>[],
  ): Effect.Effect<WorkflowInstance<Result>[]>;
  get(instanceId: string): Effect.Effect<WorkflowInstance<Result>>;
  /** Delete up to 100 instances and their stored state, returning per-instance results. */
  deleteBatch(instanceIds: string[]): Effect.Effect<WorkflowBatchDeleteResult>;
}

/** Options for starting a workflow instance. */
export interface WorkflowInstanceCreateOptions<Input = unknown> {
  id?: string;
  params?: Input;
  retention?: WorkflowInstanceRetention;
}

export interface WorkflowInstanceRetention {
  successRetention?: string | number;
  errorRetention?: string | number;
}

/** Handle for a single Cloudflare workflow instance. */
export interface WorkflowInstance<Result = unknown> {
  id: string;
  status(): Effect.Effect<WorkflowInstanceStatus<Result>>;
  pause(): Effect.Effect<void>;
  resume(): Effect.Effect<void>;
  restart(options?: WorkflowInstanceRestartOptions): Effect.Effect<void>;
  terminate(): Effect.Effect<void>;
  /** Stop execution and delete this instance and its stored state. */
  delete(): Effect.Effect<void>;
  /** Stream historical and new events; release the subscription when consumption ends. */
  subscribe(options?: WorkflowInstanceSubscribeOptions): Stream.Stream<WorkflowSubscriptionEvent>;
  sendEvent<Event = unknown>(event: WorkflowInstanceEvent<Event>): Effect.Effect<void>;
}

export interface WorkflowInstanceRestartOptions {
  from?: {
    name: string;
    count?: number;
    type?: "do" | "sleep" | "waitForEvent";
  };
}

export interface WorkflowInstanceEvent<Payload = unknown> {
  type: string;
  payload?: Payload;
}

export interface WorkflowInstanceStatus<Result = unknown> {
  status:
    | "queued"
    | "running"
    | "paused"
    | "errored"
    | "terminated"
    | "complete"
    | "waiting"
    | "waitingForPause"
    | "unknown"
    | (string & {});
  output?: Result;
  error?: { name: string; message: string } | null;
  rollback?: {
    outcome: "complete" | "failed";
    error: { name: string; message: string } | null;
  } | null;
}

/** The client over one instance of a workflow binding. */
export const wrapWorkflowInstance = <Result>(raw: any): WorkflowInstance<Result> => ({
  id: raw.id,
  status: () =>
    Effect.tryPromise(() => raw.status()).pipe(
      Effect.map((s: any) => ({
        status: s.status as string,
        output: s.output as Result,
        error: s.error,
        rollback: s.rollback,
      })),
      Effect.orDie,
    ),
  pause: () => Effect.tryPromise(() => raw.pause()).pipe(Effect.orDie),
  resume: () => Effect.tryPromise(() => raw.resume()).pipe(Effect.orDie),
  restart: (options?: WorkflowInstanceRestartOptions) =>
    Effect.tryPromise(() => raw.restart(options)).pipe(Effect.orDie),
  terminate: () => Effect.tryPromise(() => raw.terminate()).pipe(Effect.orDie),
  delete: () => Effect.tryPromise(() => raw.delete()).pipe(Effect.orDie),
  subscribe: (options) =>
    Effect.acquireDisposable(
      Effect.tryPromise(
        () => raw.subscribe(options) as Promise<runtime.WorkflowInstanceSubscription & Disposable>,
      ).pipe(Effect.orDie),
    ).pipe(
      Effect.map((subscription) =>
        Stream.fromAsyncIterable(
          {
            [Symbol.asyncIterator]: () => ({
              next: () => subscription.next(),
            }),
          },
          (error) => error,
        ).pipe(Stream.orDie),
      ),
      Stream.unwrap,
    ),
  sendEvent: <Event = unknown>(event: WorkflowInstanceEvent<Event>) =>
    Effect.tryPromise(() => raw.sendEvent(event)).pipe(Effect.orDie),
});
