/**
 * The parts of a native Workflow every workerd-based host shares: the step
 * primitives a workflow body calls, the client over a workflow binding, and
 * the export a Worker's bundle makes a `WorkflowEntrypoint` class from.
 *
 * @internal
 */
import type * as runtime from "@cloudflare/workers-types";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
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
   * Cloudflare generate an instance ID. Given an `id`, fails with
   * {@link WorkflowInstanceAlreadyExists} when an instance already has it.
   * Fails with {@link WorkflowCreationRateLimited} above Cloudflare's creation
   * rate.
   */
  create(
    options: WorkflowInstanceCreateOptions<Input> & { readonly id: string },
  ): Effect.Effect<
    WorkflowInstance<Result>,
    WorkflowInstanceAlreadyExists | WorkflowCreationRateLimited
  >;
  create(
    options?: Omit<WorkflowInstanceCreateOptions<Input>, "id">,
  ): Effect.Effect<WorkflowInstance<Result>, WorkflowCreationRateLimited>;
  create(
    options?: WorkflowInstanceCreateOptions<Input>,
  ): Effect.Effect<
    WorkflowInstance<Result>,
    WorkflowInstanceAlreadyExists | WorkflowCreationRateLimited
  >;
  /**
   * Start up to 100 instances, from a list or as `count` with the same
   * options. Instances that can't start, such as an id already in use (code
   * `10405`), are reported in `errors` by their position in the batch. Fails
   * with {@link WorkflowCreationRateLimited} above Cloudflare's creation rate.
   */
  createBatch(
    options: WorkflowBatchCreateOptions<Input>,
  ): Effect.Effect<WorkflowBatchCreateResult<Result>, WorkflowCreationRateLimited>;
  /** Get an instance by id. Fails with {@link WorkflowInstanceNotFound} when there is none. */
  get(instanceId: string): Effect.Effect<WorkflowInstance<Result>, WorkflowInstanceNotFound>;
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

/** What {@link WorkflowHandle.createBatch} starts: listed instances, or `count` alike. */
export type WorkflowBatchCreateOptions<Input = unknown> =
  | {
      instances: WorkflowInstanceCreateOptions<Input>[];
      count?: never;
      params?: never;
      retention?: never;
    }
  | {
      count: number;
      params?: Input;
      retention?: WorkflowInstanceRetention;
      instances?: never;
    };

/** The instances a batch started, and why each of the others didn't. */
export interface WorkflowBatchCreateResult<Result = unknown> {
  created: WorkflowInstance<Result>[];
  errors: WorkflowBatchCreateError[];
}

/** An instance of a batch that didn't start, by its position in the batch. */
export interface WorkflowBatchCreateError {
  index: number;
  id?: string;
  /** Cloudflare's code: `10405` when the id is already in use. */
  code: number;
  message: string;
}

/** {@link WorkflowHandle.create} was given an id another instance already has. */
export class WorkflowInstanceAlreadyExists extends Data.TaggedError(
  "WorkflowInstanceAlreadyExists",
)<{ readonly id: string; readonly message: string; readonly cause: unknown }> {}

/**
 * No instance has that id. On Cloudflare, reads lag a delete: a deleted
 * instance can still answer for a while.
 */
export class WorkflowInstanceNotFound extends Data.TaggedError("WorkflowInstanceNotFound")<{
  readonly id: string;
  readonly message: string;
  readonly cause: unknown;
}> {}

/**
 * Cloudflare refused to resume the instance (`instance.cannot_resume`): it
 * isn't paused, or it has finished. Local workerd resumes it anyway.
 */
export class WorkflowInstanceCannotResume extends Data.TaggedError("WorkflowInstanceCannotResume")<{
  readonly id: string;
  readonly message: string;
  readonly cause: unknown;
}> {}

/** The instance has finished, so it can't be terminated (`instance.cannot_terminate`). */
export class WorkflowInstanceCannotTerminate extends Data.TaggedError(
  "WorkflowInstanceCannotTerminate",
)<{ readonly id: string; readonly message: string; readonly cause: unknown }> {}

/**
 * The instance has finished, so it takes no more events
 * (`instance.in_finite_state`). Local workerd accepts the event anyway.
 */
export class WorkflowInstanceFinished extends Data.TaggedError("WorkflowInstanceFinished")<{
  readonly id: string;
  readonly message: string;
  readonly cause: unknown;
}> {}

/**
 * Cloudflare refused to start more instances of this Workflow for now
 * (`rate_limit.workflow_instance_creation`, above 100 a second). Local workerd
 * has no such limit.
 */
export class WorkflowCreationRateLimited extends Data.TaggedError("WorkflowCreationRateLimited")<{
  readonly message: string;
  readonly cause: unknown;
}> {}

type ExpectedFailure =
  | WorkflowInstanceAlreadyExists
  | WorkflowInstanceNotFound
  | WorkflowInstanceCannotResume
  | WorkflowInstanceCannotTerminate
  | WorkflowInstanceFinished
  | WorkflowCreationRateLimited;

/**
 * The binding reports these states only by a code in its error message, such
 * as `(instance.not_found)`; it sets no error code or class.
 */
const expectedFailure = (id: string | undefined, cause: unknown): ExpectedFailure | undefined => {
  const message = cause instanceof Error ? cause.message : String(cause);
  if (message.includes("rate_limit.workflow_instance_creation")) {
    return new WorkflowCreationRateLimited({ message, cause });
  }
  if (id === undefined) return undefined;
  if (message.includes("instance.already_exists")) {
    return new WorkflowInstanceAlreadyExists({ id, message, cause });
  }
  if (message.includes("instance.not_found")) {
    return new WorkflowInstanceNotFound({ id, message, cause });
  }
  if (message.includes("instance.cannot_resume")) {
    return new WorkflowInstanceCannotResume({ id, message, cause });
  }
  if (message.includes("instance.cannot_terminate")) {
    return new WorkflowInstanceCannotTerminate({ id, message, cause });
  }
  if (message.includes("instance.in_finite_state")) {
    return new WorkflowInstanceFinished({ id, message, cause });
  }
  return undefined;
};

/**
 * Call the binding, failing with the expected states `tags` names and dying
 * with anything else, as the `UnknownError` it rejected with.
 */
const bindingCall = <A, const Tags extends ReadonlyArray<ExpectedFailure["_tag"]>>(
  id: string | undefined,
  tags: Tags,
  call: () => Promise<A>,
): Effect.Effect<A, Extract<ExpectedFailure, { readonly _tag: Tags[number] }>> => {
  const accepted = (
    failure: ExpectedFailure | undefined,
  ): failure is Extract<ExpectedFailure, { readonly _tag: Tags[number] }> =>
    failure !== undefined && tags.includes(failure._tag);
  return Effect.tryPromise(call).pipe(
    Effect.catch((error) => {
      const failure = expectedFailure(id, error.cause);
      return accepted(failure) ? Effect.fail(failure) : Effect.die(error);
    }),
  );
};

/** Handle for a single Cloudflare workflow instance. */
export interface WorkflowInstance<Result = unknown> {
  id: string;
  status(): Effect.Effect<WorkflowInstanceStatus<Result>, WorkflowInstanceNotFound>;
  pause(): Effect.Effect<void, WorkflowInstanceNotFound>;
  /** Fails with {@link WorkflowInstanceCannotResume} unless the instance is paused. */
  resume(): Effect.Effect<void, WorkflowInstanceNotFound | WorkflowInstanceCannotResume>;
  restart(options?: WorkflowInstanceRestartOptions): Effect.Effect<void, WorkflowInstanceNotFound>;
  /** Fails with {@link WorkflowInstanceCannotTerminate} once the instance has finished. */
  terminate(): Effect.Effect<void, WorkflowInstanceNotFound | WorkflowInstanceCannotTerminate>;
  /** Stop execution and delete this instance and its stored state. */
  delete(): Effect.Effect<void, WorkflowInstanceNotFound>;
  /** Stream historical and new events; release the subscription when consumption ends. */
  subscribe(options?: WorkflowInstanceSubscribeOptions): Stream.Stream<WorkflowSubscriptionEvent>;
  /** Fails with {@link WorkflowInstanceFinished} once the instance has finished. */
  sendEvent<Event = unknown>(
    event: WorkflowInstanceEvent<Event>,
  ): Effect.Effect<void, WorkflowInstanceNotFound | WorkflowInstanceFinished>;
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
    bindingCall(raw.id, ["WorkflowInstanceNotFound"], () => raw.status()).pipe(
      Effect.map((s: any) => ({
        status: s.status as string,
        output: s.output as Result,
        error: s.error,
        rollback: s.rollback,
      })),
    ),
  pause: () => bindingCall(raw.id, ["WorkflowInstanceNotFound"], () => raw.pause()),
  resume: () =>
    bindingCall(raw.id, ["WorkflowInstanceNotFound", "WorkflowInstanceCannotResume"], () =>
      raw.resume(),
    ),
  restart: (options?: WorkflowInstanceRestartOptions) =>
    bindingCall(raw.id, ["WorkflowInstanceNotFound"], () => raw.restart(options)),
  terminate: () =>
    bindingCall(raw.id, ["WorkflowInstanceNotFound", "WorkflowInstanceCannotTerminate"], () =>
      raw.terminate(),
    ),
  delete: () => bindingCall(raw.id, ["WorkflowInstanceNotFound"], () => raw.delete()),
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
    bindingCall(raw.id, ["WorkflowInstanceNotFound", "WorkflowInstanceFinished"], () =>
      raw.sendEvent(event),
    ),
});

/** The instance methods of a {@link WorkflowHandle} over a workflow binding. */
export const workflowInstances = <Input, Result>(
  binding: runtime.Workflow<Input>,
): Pick<WorkflowHandle<Input, Result>, "create" | "createBatch" | "deleteBatch" | "get"> => ({
  create: ((options?: WorkflowInstanceCreateOptions<Input>) =>
    bindingCall(options?.id, ["WorkflowInstanceAlreadyExists", "WorkflowCreationRateLimited"], () =>
      binding.create(options as runtime.WorkflowInstanceCreateOptions<Input>),
    ).pipe(Effect.map((raw) => wrapWorkflowInstance<Result>(raw)))) as WorkflowHandle<
    Input,
    Result
  >["create"],
  createBatch: (options) =>
    bindingCall(undefined, ["WorkflowCreationRateLimited"], () =>
      binding.createBatch(options as runtime.WorkflowBatchCreateOptions<Input>),
    ).pipe(
      Effect.map(({ created, errors }) => ({
        created: created.map((raw) => wrapWorkflowInstance<Result>(raw)),
        errors,
      })),
    ),
  deleteBatch: (instanceIds) =>
    Effect.tryPromise(() => binding.deleteBatch(instanceIds)).pipe(Effect.orDie),
  get: (instanceId) =>
    bindingCall(instanceId, ["WorkflowInstanceNotFound"], () => binding.get(instanceId)).pipe(
      Effect.map((raw) => wrapWorkflowInstance<Result>(raw)),
    ),
});
