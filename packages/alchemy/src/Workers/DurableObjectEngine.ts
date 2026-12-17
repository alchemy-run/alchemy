import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import { Workflow, WorkflowEngine } from "effect/workflow";
import { type Callbacks, makeCallback } from "../Callback.ts";
import type { RuntimeContext } from "../RuntimeContext.ts";
import {
  CurrentActivity,
  decodeExit,
  decodeResult,
  encodeExit,
  encodeResult,
  intoStoredResult,
  makeCurrentActivity,
  payloadCodec,
} from "../WorkflowEncoding.ts";
import { OnResult, StorageName, statusOf } from "../Workflows.ts";
import type { ObjectStorage } from "./ObjectHost.ts";
import { type Journal, openJournal, type SqlStorage } from "./WorkflowJournal.ts";

/** What a provider supplies to host the engine's Durable Objects. */
export interface DurableObjectEngineHost<Host, State> {
  /** Declare a Durable Object class on the host Worker, during its init. */
  readonly declare: (
    name: string,
    impl: ObjectImpl<State>,
  ) => Effect.Effect<Namespace, never, Host>;
  /** The provider's per-instance Durable Object state. */
  readonly state: Context.Key<State, StateService>;
}

type StateService = {
  readonly storage: SqlStorage | ObjectStorage;
};

/**
 * Effect's `WorkflowEngine` on Durable Objects. Each workflow gets its own
 * class, and each execution is one instance of it, named by its execution
 * id, with its journal in that instance's storage.
 *
 * A run replays the workflow from the top: finished activities return their
 * stored results, and the first unfinished one runs and is stored. A run that
 * waits on a `DurableClock` or `DurableDeferred` that isn't ready suspends,
 * and the clock firing or the deferred being completed runs it again. Every
 * run happens in one durable callback per execution, so runs never overlap,
 * and a run that fails or is cut short is retried.
 *
 * A `Workflows.OnResult` in the context the engine builds in is called from
 * the execution's object each time it stores a result, scheduled in the same
 * transaction as the result and retried until it succeeds.
 *
 * Providers supply how to declare a Durable Object class on their Worker and
 * the tag of their per-instance state.
 *
 * @internal
 */
export const makeDurableObjectEngine = <Host, State>(
  host: DurableObjectEngineHost<Host, State>,
): Layer.Layer<WorkflowEngine.WorkflowEngine, never, Host> =>
  Layer.effect(
    WorkflowEngine.WorkflowEngine,
    Effect.gen(function* () {
      // Workflows register while their Layers build, inside the Worker's init
      // phase; declaring a Durable Object class needs that context.
      const init = yield* Effect.context<Host>();
      const onResult = Option.getOrUndefined(yield* Effect.serviceOption(OnResult));
      const namespaces = new Map<string, Namespace>();

      const namespaceOf = (workflowName: string) =>
        Effect.suspend(() => {
          const namespace = namespaces.get(workflowName);
          return namespace
            ? Effect.succeed(namespace)
            : Effect.die(new Error(`Workflow ${workflowName} is not registered`));
        });
      // An object that resets breaks the stub its call was made on, so each
      // attempt of a retried call gets a new one.
      const callExecution = <A = void>(
        workflowName: string,
        executionId: string,
        invoke: (stub: Stub) => Effect.Effect<unknown, unknown>,
      ) =>
        Effect.flatMap(namespaceOf(workflowName), (namespace) =>
          call<A>(Effect.suspend(() => invoke(namespace.getByName(executionId)))),
        );

      const engine: WorkflowEngine.WorkflowEngine["Service"] = WorkflowEngine.makeUnsafe({
        register: (workflow, execute) =>
          Effect.gen(function* () {
            if (namespaces.has(workflow._tag)) return;
            const namespace = yield* host
              .declare(
                `${workflowClassName(workflow)}Workflow`,
                executionObject(host.state, {
                  workflow: workflow as AnyWorkflow,
                  execute,
                  engine: () => engine,
                  onResult,
                }),
              )
              .pipe(Effect.provide(init));
            namespaces.set(workflow._tag, namespace);
          }),

        execute: (workflow, options) =>
          Effect.gen(function* () {
            const payload = yield* Schema.encodeEffect(payloadCodec(workflow as AnyWorkflow))(
              options.payload,
            ).pipe(Effect.orDie);
            const parent: ParentRef | null = options.parent
              ? {
                  workflowName: options.parent.workflow._tag,
                  executionId: options.parent.executionId,
                }
              : null;
            const result = yield* callExecution<string | null>(
              workflow._tag,
              options.executionId,
              (stub) =>
                stub.start(options.executionId, JSON.stringify(payload), JSON.stringify(parent)),
            );
            if (options.discard) return undefined;
            return result === null
              ? Workflow.Suspended.make({})
              : yield* decodeResult(workflow as AnyWorkflow, result);
          }) as Effect.Effect<any>,

        poll: (workflow, executionId) =>
          Effect.gen(function* () {
            const polled = yield* callExecution<{
              readonly started: boolean;
              readonly result: string | null;
            }>(workflow._tag, executionId, (stub) => stub.poll());
            if (!polled.started) return Option.none();
            if (polled.result === null) return Option.some(Workflow.Suspended.make({}));
            return Option.some(yield* decodeResult(workflow as AnyWorkflow, polled.result));
          }),

        interrupt: (workflow, executionId) =>
          callExecution(workflow._tag, executionId, (stub) => stub.interrupt()),

        interruptUnsafe: (workflow, executionId) =>
          callExecution(workflow._tag, executionId, (stub) => stub.interruptUnsafe()),

        resume: (workflow, executionId) =>
          callExecution(workflow._tag, executionId, (stub) => stub.resume()),

        // An activity's result is stored the first time it completes and
        // replayed on every run after that.
        activityExecute: (activity, attempt) =>
          Effect.gen(function* () {
            const execution = yield* currentExecution("activity execution");
            const instance = yield* WorkflowEngine.WorkflowInstance;
            const key = `${activity.name}/${attempt}`;
            const stored = yield* execution.journal.activity(key);
            if (stored !== undefined) {
              return new Workflow.Complete({ exit: yield* decodeExit(stored) });
            }
            const activityInstance = WorkflowEngine.WorkflowInstance.initial(
              instance.workflow,
              instance.executionId,
            );
            activityInstance.interrupted = instance.interrupted;
            const result = yield* activity.executeEncoded.pipe(
              Workflow.intoResult,
              Effect.provide(
                Layer.mergeAll(
                  Layer.succeed(WorkflowEngine.WorkflowInstance, activityInstance),
                  Layer.succeed(
                    CurrentActivity,
                    makeCurrentActivity(
                      instance.workflow._tag,
                      instance.executionId,
                      activity.name,
                    ),
                  ),
                ),
              ),
            );
            if (result._tag === "Complete") {
              yield* execution.journal.storeActivity(key, yield* encodeExit(result.exit));
            }
            return result;
          }),

        deferredResult: (deferred) =>
          Effect.gen(function* () {
            const execution = yield* currentExecution("DurableDeferred reads");
            const stored = yield* execution.journal.deferred(deferred.name);
            if (stored === undefined) return Option.none();
            return Option.some(yield* decodeExit(stored));
          }),

        // Completing a deferred of the running execution writes locally;
        // anything else goes to the execution's Durable Object.
        deferredDone: (options) =>
          Effect.gen(function* () {
            const exit = yield* encodeExit(options.exit);
            const current = yield* Effect.serviceOption(CurrentExecution);
            if (
              Option.isSome(current) &&
              current.value.workflowName === options.workflowName &&
              current.value.executionId === options.executionId
            ) {
              return yield* current.value.complete(options.deferredName, exit);
            }
            yield* callExecution(options.workflowName, options.executionId, (stub) =>
              stub.deferredDone(options.deferredName, exit),
            );
          }),

        // A clock keeps the due time it was first given, however many times
        // the run replays past `DurableClock.sleep`.
        scheduleClock: (_workflow, options) =>
          Effect.gen(function* () {
            const execution = yield* currentExecution("DurableClock scheduling");
            const now = yield* Clock.currentTimeMillis;
            const due = yield* execution.journal.clock(
              options.clock.name,
              options.clock.deferred.name,
              now + Duration.toMillis(options.clock.duration),
            );
            yield* execution.scheduleClock(options.clock.name, options.clock.deferred.name, due);
          }),
      });

      return engine;
    }),
  );

// ---------------------------------------------------------------- the execution object

type AnyWorkflow = Workflow.AnyWithProps;

type Execute = (
  payload: object,
  executionId: string,
) => Effect.Effect<
  unknown,
  unknown,
  WorkflowEngine.WorkflowInstance | WorkflowEngine.WorkflowEngine
>;

interface Registration {
  readonly workflow: AnyWorkflow;
  readonly execute: Execute;
  readonly engine: () => WorkflowEngine.WorkflowEngine["Service"];
  readonly onResult: OnResult["Service"] | undefined;
}

interface ParentRef {
  readonly workflowName: string;
  readonly executionId: string;
}

/**
 * The execution a run belongs to. The engine's in-run operations (activities,
 * deferreds, clocks) read and write its journal through this.
 */
class CurrentExecution extends Context.Service<
  CurrentExecution,
  {
    readonly workflowName: string;
    readonly executionId: string;
    readonly journal: Journal;
    readonly complete: (deferredName: string, exit: string) => Effect.Effect<void>;
    readonly scheduleClock: (
      name: string,
      deferredName: string,
      due: number,
    ) => Effect.Effect<void>;
  }
>()("alchemy/Workers/DurableObjectEngine/CurrentExecution") {}

const currentExecution = (operation: string) =>
  Effect.flatMap(Effect.serviceOption(CurrentExecution), (current) =>
    Option.isSome(current)
      ? Effect.succeed(current.value)
      : Effect.die(
          new Error(`DurableObjectEngine: ${operation} only runs inside a workflow execution`),
        ),
  );

/** The single job id every wake-up schedules, so pending wake-ups collapse into one run. */
const RUN = "run";

/** The job that tells `Workflows.OnResult` the execution stored its result. */
const STORED = "stored";

/** One workflow execution: its journal, and the runs that replay it. */
const executionObject = <State>(
  stateTag: Context.Key<State, StateService>,
  registration: Registration,
): ObjectImpl<State> =>
  Effect.gen(function* () {
    const state = yield* stateTag;
    return Effect.gen(function* () {
      const context = yield* Effect.context<RuntimeContext>();
      const journal = yield* openJournal(state.storage, context);
      const { read: readExecution, transaction, advance } = journal;

      // Every wake-up (a start, a completed deferred, a fired clock, an
      // interrupt) records what changed and schedules this one job. Jobs run
      // one at a time and are retried until a run succeeds.
      const runs = yield* makeCallback(RUN, () => run);
      // Advance the journal's cursor in the same transaction as the wake-up
      // so a successful step doesn't inherit its predecessor's retry backoff.
      const wake = (progress?: number) =>
        runs
          .schedule(RUN, { after: 0, payload: {}, progress })
          .pipe(Effect.orDie, Effect.provide(context));

      const complete = (deferredName: string, exit: string) =>
        transaction(
          Effect.gen(function* () {
            const inserted = yield* journal.complete(deferredName, exit);
            if (inserted) return yield* wake(yield* advance);
            // Completed already, and that completion woke the run. Replacing a
            // pending wake-up here would hand it this caller's retry budget.
            const pending = yield* runs.getStatus(RUN).pipe(Effect.orDie);
            if (pending === undefined) yield* wake();
          }),
        );

      const clocks = yield* makeCallback("clock", (job: { readonly deferred: string }) =>
        Effect.gen(function* () {
          yield* complete(job.deferred, yield* encodeExit(Exit.void));
        }),
      );
      // Replays reach the same sleep again: a clock that's done or already
      // pending is left alone.
      const scheduleClock = (name: string, deferredName: string, due: number) =>
        transaction(
          Effect.gen(function* () {
            if ((yield* journal.deferred(deferredName)) !== undefined) return;
            if ((yield* clocks.getStatus(name).pipe(Effect.orDie)) !== undefined) return;
            yield* clocks
              .schedule(name, {
                at: due,
                payload: { deferred: deferredName },
                progress: yield* advance,
              })
              .pipe(Effect.orDie);
          }),
        );

      // Scheduled in the transaction that stores the result, so the hook is
      // told even if the instance resets between the two, and retried until
      // it succeeds.
      const stored = yield* makeCallback(STORED, () =>
        Effect.gen(function* () {
          const row = yield* readExecution;
          if (registration.onResult === undefined || !row?.result) return;
          const { exit } = yield* decodeResult(registration.workflow, row.result);
          yield* registration.onResult({
            workflow: registration.workflow._tag,
            executionId: row.execution_id,
            status: statusOf(exit),
          });
        }).pipe(Effect.provide(context)),
      );
      /** Store the result, unless one is stored already, and tell the hook. */
      const storeResult = (result: string) =>
        transaction(
          Effect.gen(function* () {
            const updated = yield* journal.storeResult(result);
            if (!updated || registration.onResult === undefined) return;
            yield* stored
              .schedule(STORED, { after: 0, payload: {}, progress: yield* advance })
              .pipe(Effect.orDie);
          }),
        );

      const run: Effect.Effect<void> = Effect.gen(function* () {
        const row = yield* readExecution;
        if (row === undefined) return;
        // A child can commit its result and then fail to wake its parent.
        // Redelivery retries just the wake, without replaying the child.
        if (row.result !== null) return yield* resumeParent(registration, journal, row.parent);
        // A duplicate start reads this to tell a run that suspended from an
        // execution whose first run was never scheduled.
        yield* journal.markRan;
        const { workflow, execute } = registration;
        const payload = yield* Schema.decodeEffect(payloadCodec(workflow))(
          JSON.parse(row.payload),
        ).pipe(Effect.orDie);
        const instance = WorkflowEngine.WorkflowInstance.initial(workflow, row.execution_id);
        const result = yield* execute(payload as object, row.execution_id).pipe(
          // An interrupted execution replays to where it waits, then is
          // interrupted there, which fails it and runs its compensations.
          Effect.onExit(() => {
            if (row.interrupted !== 1) return Effect.void;
            instance.interrupted = true;
            instance.suspended = false;
            return Effect.withFiber((fiber) => fiber.pipe(Fiber.interrupt, Effect.interruptible));
          }),
          intoStoredResult,
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(WorkflowEngine.WorkflowInstance, instance),
              Layer.succeed(WorkflowEngine.WorkflowEngine, registration.engine()),
              Layer.succeed(CurrentExecution, {
                workflowName: workflow._tag,
                executionId: row.execution_id,
                journal,
                complete,
                scheduleClock,
              }),
            ),
          ),
        );
        // Suspended: a clock or a completed deferred wakes it again.
        if (result._tag === "Suspended") return;
        yield* storeResult(yield* encodeResult(workflow, result.exit));
        yield* resumeParent(registration, journal, row.parent);
      });

      const result = Effect.map(readExecution, (row) => row?.result ?? null);

      return {
        /** Create the execution if it's new, and return its result once it has one. */
        start: (executionId: string, payload: string, parent: string) =>
          reportDefects(
            Effect.gen(function* () {
              // The execution and its first run commit together: a start that
              // fails leaves neither, and its retry creates both.
              yield* transaction(
                Effect.gen(function* () {
                  const existing = yield* readExecution;
                  if (existing === undefined) {
                    yield* journal.start(executionId, payload, parent === "null" ? null : parent);
                    return yield* wake();
                  }
                  // An earlier engine committed the execution before
                  // scheduling its first run, so a failed schedule stranded
                  // it. Schedule that run now; a run that is pending, has
                  // ever run, or has finished is left alone.
                  if (existing.result !== null) return;
                  if (yield* journal.ran) return;
                  const pending = yield* runs.getStatus(RUN).pipe(Effect.orDie);
                  if (pending === undefined) yield* wake();
                }),
              );
              return yield* result;
            }),
          ),
        poll: () =>
          reportDefects(
            Effect.map(readExecution, (row) => ({
              started: row !== undefined,
              result: row?.result ?? null,
            })),
          ),
        deferredDone: (deferredName: string, exit: string) =>
          reportDefects(complete(deferredName, exit)),
        resume: () => reportDefects(wake()),
        // The next run replays with the instance marked interrupted, which
        // fails the workflow and runs its compensations.
        interrupt: () => journal.interrupt.pipe(Effect.andThen(wake()), transaction, reportDefects),
        // Stop without running compensations.
        interruptUnsafe: () =>
          reportDefects(
            Effect.gen(function* () {
              yield* runs.cancel(RUN).pipe(Effect.orDie, Effect.provide(context));
              yield* journal.interrupt;
              yield* storeResult(yield* encodeResult(registration.workflow, Exit.interrupt()));
            }),
          ),
      };
    });
  });

/** A child execution finished: its parent replays and reads the child's result. */
const resumeParent = (registration: Registration, journal: Journal, encoded: string | null) =>
  Effect.gen(function* () {
    if (encoded === null) return;
    const parent: ParentRef = JSON.parse(encoded);
    const engine = registration.engine();
    yield* engine.resume({ _tag: parent.workflowName } as Workflow.Any, parent.executionId);
    // Only clear the parent once it accepted the wake. A late signal can wake the child again.
    yield* journal.clearParent;
  });

// ---------------------------------------------------------------- Durable Object calls

const DefectTag = "alchemy/Workers/DurableObjectEngine/Defect";

/**
 * Workers RPC replaces thrown errors with an opaque "internal error". Return
 * failures as data instead, and rethrow them as defects on the calling side.
 */
const reportDefects = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.catchCause((cause) =>
      Effect.succeed({ [DefectTag]: Cause.pretty(cause) } as unknown as A),
    ),
  );

/**
 * Call an execution's Durable Object. Every method is idempotent, so a call
 * that fails in transit (an instance resetting, or still running the previous
 * script during a deploy) is retried for about a minute.
 */
const call = <A = void>(effect: Effect.Effect<unknown, unknown>): Effect.Effect<A> =>
  effect.pipe(
    Effect.catchDefect((defect) => Effect.fail(defect)),
    Effect.retry({
      schedule: Schedule.min([Schedule.exponential("100 millis"), Schedule.spaced("2 seconds")]),
      times: 35,
    }),
    Effect.orDie,
    Effect.flatMap((value) =>
      value !== null && typeof value === "object" && DefectTag in value
        ? Effect.die(new Error(String((value as Record<string, unknown>)[DefectTag])))
        : Effect.succeed(value as A),
    ),
  );

interface Stub {
  readonly [method: string]: (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown, unknown>;
}

/** A declared Durable Object class: stubs by instance name. */
export interface Namespace {
  readonly getByName: (name: string) => Stub;
}

/** The two-stage implementation of an execution object. */
/**
 * Provide an engine object's instances with a host's `Callbacks`
 * implementation. Every host's `declare` does this with its own.
 */
export const provideCallbacks = <State, R>(
  impl: ObjectImpl<State>,
  callbacks: Layer.Layer<Callbacks, never, R>,
) =>
  Effect.map(impl, (instance) => instance.pipe(Effect.provide(callbacks))) as Effect.Effect<
    Effect.Effect<Record<string, unknown>, never, State | RuntimeContext | Scope.Scope | R>,
    never,
    State
  >;

export type ObjectImpl<State> = Effect.Effect<
  Effect.Effect<Record<string, unknown>, never, State | RuntimeContext | Callbacks | Scope.Scope>,
  never,
  State
>;

/**
 * The class name a workflow's runs are stored under: its `StorageName`, which
 * may be dotted like a Domain model's `Billing.OpenAccount`, or else its name.
 */
const workflowClassName = (workflow: Workflow.Any) => {
  const storageName = Context.getOrUndefined(workflow.annotations, StorageName);
  return storageName === undefined
    ? workflow._tag.replace(/[^A-Za-z0-9_]/g, "_")
    : storageName.replace(/[^A-Za-z0-9_.]/g, "_");
};
