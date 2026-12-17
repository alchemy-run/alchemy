import {
  DBOS,
  type DBOSClient,
  type WorkflowHandle,
  type WorkflowStatus,
} from "@dbos-inc/dbos-sdk";
import { ALCHEMY_PHASE } from "alchemy/Phase";
import { createHostRuntimeContext } from "alchemy/Runtime/Process";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { CurrentStack } from "alchemy/Stack";
import {
  decodeResult,
  encodeExit,
  encodeResult,
  intoStoredResult,
  payloadCodec,
} from "alchemy/WorkflowEncoding";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { DurableClock, Workflow, WorkflowEngine } from "effect/workflow";
import type { TransactionClient } from "../Client.ts";
import { activityExecute, CurrentRun, currentRun, deferredResult, makeRun } from "./Activities.ts";
import { workflowClock } from "./Clock.ts";
import { type Message, topic } from "./Inbox.ts";
import { postgresName } from "./Names.ts";

/** Producer queue settings. Supply an open pg transaction to enqueue atomically with your writes. */
export interface RemoteEngineOptions extends Pick<
  Parameters<DBOSClient["enqueue"]>[0],
  | "queueName"
  | "queuePartitionKey"
  | "appVersion"
  | "priority"
  | "delaySeconds"
  | "workflowTimeoutMS"
  | "deduplicationID"
  | "attributes"
  | "authenticatedUser"
  | "authenticatedRoles"
> {
  readonly transaction?: TransactionClient;
}

/** Override DBOS's recovery limit on an individual workflow. */
export const MaxRecoveryAttempts = Context.Reference<number | undefined>(
  "alchemy/DBOS/Workflows/MaxRecoveryAttempts",
  { defaultValue: () => undefined },
);

type Handler = Parameters<WorkflowEngine.Encoded["register"]>[1];
type Registered = (input: unknown, context?: unknown) => Promise<string>;
interface Remote {
  readonly client: DBOSClient;
  readonly options: RemoteEngineOptions;
}

// DBOS stores a thrown error as ERROR and preserves its enumerable fields
// across processes. Keep the encoded exit so a reader can recover typed failures.
class WorkflowFailure extends Data.TaggedError("DBOS.WorkflowFailure")<{
  readonly message: string;
  readonly alchemyExit: string;
}> {}

const failure = (workflow: Workflow.Any, error: unknown) =>
  error instanceof Error && "alchemyExit" in error && typeof error.alchemyExit === "string"
    ? decodeResult(workflow, error.alchemyExit)
    : Effect.succeed(new Workflow.Complete({ exit: Exit.die(error) }));

const resultOf = (workflow: Workflow.Any, status: WorkflowStatus) => {
  switch (status.status) {
    case "SUCCESS":
      return typeof status.output === "string"
        ? decodeResult(workflow, status.output)
        : failure(workflow, new Error(`Invalid result for workflow ${workflow._tag}`));
    case "ERROR":
    case "MAX_RECOVERY_ATTEMPTS_EXCEEDED":
      return failure(workflow, status.error ?? new Error(status.status));
    case "CANCELLED":
      return Effect.succeed(new Workflow.Complete({ exit: Exit.interrupt() }));
    default:
      return Effect.succeed(Workflow.Suspended.make({}));
  }
};

const runWorkflow =
  (
    engine: WorkflowEngine.WorkflowEngine["Service"],
    workflow: Workflow.Any,
    execute: Handler,
  ): Registered =>
  async (input, context) => {
    const executionId = DBOS.workflowID!;
    const run = makeRun(WorkflowEngine.WorkflowInstance.initial(workflow, executionId));
    // A scheduled tick comes from the SDK as two arguments: Date and context.
    // Explicit starts always pass a single, schema-encoded payload.
    const value = input instanceof Date ? { scheduledAt: input.toISOString(), context } : input;
    const result = await Effect.gen(function* () {
      const payload = yield* Schema.decodeEffect(payloadCodec(workflow))(value).pipe(Effect.orDie);
      for (;;) {
        const { instance } = run;
        // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- the registered handler's error is erased by WorkflowEngine
        const result = yield* intoStoredResult(execute(payload as object, executionId)).pipe(
          Effect.provideService(WorkflowEngine.WorkflowInstance, instance),
        );
        if (result._tag === "Complete") return result.exit;

        // SuspendOnFailure can also apply to the handler itself. Hold its
        // compensations until the caller chooses to interrupt or replay it.
        const wake = yield* Effect.exit(run.inbox.wait(instance));
        if (Exit.isFailure(wake)) {
          yield* Scope.close(instance.scope, wake);
          return wake;
        }
        instance.abandoned = true;
        yield* Scope.close(instance.scope, Exit.void);
        run.instance = WorkflowEngine.WorkflowInstance.initial(workflow, executionId);
      }
    }).pipe(
      Effect.flatMap((result) =>
        Effect.map(encodeResult(workflow, result), (exit) => ({
          exit,
          failed: Exit.isFailure(result),
        })),
      ),
      Effect.provideService(WorkflowEngine.WorkflowEngine, engine),
      Effect.provideService(CurrentRun, run),
      Effect.provideService(DurableClock.InMemoryThreshold, Duration.zero),
      Effect.provideService(RuntimeContext, createHostRuntimeContext("DBOS")(executionId)),
      Effect.updateService(Clock.Clock, (clock) => workflowClock(clock, run.inOrder)),
      Random.withSeed(executionId),
      Effect.runPromise,
    );
    if (result.failed)
      throw new WorkflowFailure({
        message: `Workflow ${workflow._tag} failed (${executionId})`,
        alchemyExit: result.exit,
      });
    return result.exit;
  };

export const makeEngine = (remote?: Remote) => {
  const handlers = new Map<string, Registered>();
  const transport = remote?.client ?? DBOS;
  const send = (id: string, message: Message, key?: string) =>
    Effect.promise(() => transport.send(id, message, topic, key));

  const start = (
    workflow: Workflow.Any,
    executionId: string,
    payload: unknown,
  ): Promise<WorkflowHandle<string>> => {
    if (remote) {
      const { transaction, ...options } = remote.options;
      const params = { ...options, workflowName: workflow._tag, workflowID: executionId };
      return transaction
        ? remote.client.enqueueInTransaction<Registered>(transaction, params, payload)
        : remote.client.enqueue<Registered>(params, payload);
    }
    const fn = handlers.get(workflow._tag);
    if (!fn) throw new Error(`Workflow ${workflow._tag} is not hosted here`);
    return DBOS.startWorkflow(fn, { workflowID: executionId })(payload);
  };

  const engine: WorkflowEngine.WorkflowEngine["Service"] = WorkflowEngine.makeUnsafe({
    register: (workflow, execute) =>
      Effect.gen(function* () {
        if (remote)
          return yield* Effect.die(new Error("Register workflows on DBOS.Workflows.NativeEngine"));
        // Planning can build the same Layer repeatedly. Don't touch the SDK registry there.
        if ((yield* CurrentStack) !== undefined && (yield* ALCHEMY_PHASE) !== "runtime") return;
        const fn = DBOS.registerWorkflow(runWorkflow(engine, workflow, execute), {
          name: workflow._tag,
          maxRecoveryAttempts: Context.get(workflow.annotations, MaxRecoveryAttempts),
        });
        handlers.set(workflow._tag, fn);
      }),

    execute: (workflow, opts) => {
      type Result = typeof opts.discard extends true ? void : Workflow.Result<unknown, unknown>;
      return Effect.gen(function* () {
        const input = yield* Schema.encodeEffect(payloadCodec(workflow))(opts.payload).pipe(
          Effect.orDie,
        );
        const parent = opts.parent && !remote ? yield* currentRun : undefined;
        const launch = () => start(workflow, opts.executionId, input);
        const handle = yield* Effect.promise(() => (parent ? parent.inOrder(launch) : launch()));
        if (opts.discard) return;

        // A parent can be interrupted while its child waits for a signal.
        // Bound the durable join so the parent can observe that interrupt
        // and Effect can propagate it to the child through its finalizer.
        for (;;) {
          const result = yield* Effect.tryPromise(() =>
            parent
              ? parent.inOrder(() =>
                  DBOS.getResult<string>(handle.workflowID, {
                    timeoutSeconds: 5,
                    pollingIntervalMs: 100,
                  }),
                )
              : handle.getResult({ pollingIntervalMs: 100 }),
          ).pipe(
            Effect.matchEffect({
              onFailure: ({ cause }) => failure(workflow, cause),
              onSuccess: (exit) =>
                exit === null ? Effect.succeed(undefined) : decodeResult(workflow, exit),
            }),
          );
          if (result) return result;
          if (parent) yield* parent.inbox.check(parent.instance);
        }
      }) as Effect.Effect<Result>;
    },

    poll: (workflow, id) =>
      Effect.gen(function* () {
        const status = yield* Effect.promise(() =>
          remote ? remote.client.getWorkflow(id) : DBOS.getWorkflowStatus(id),
        );
        if (!status || status.workflowName !== workflow._tag) return Option.none();
        return Option.some(yield* resultOf(workflow, status));
      }),

    interrupt: (_, id) => send(id, { type: "interrupt" }, `${topic}/interrupt`),
    interruptUnsafe: (_, id) => Effect.promise(() => transport.cancelWorkflow(id)),
    resume: (_, id) => send(id, { type: "resume" }),

    activityExecute,
    deferredResult,
    deferredDone: ({ executionId, deferredName: name, exit }) =>
      Effect.gen(function* () {
        const run = yield* Effect.serviceOption(CurrentRun);
        const local =
          Option.isSome(run) && run.value.instance.executionId === executionId
            ? run.value
            : undefined;
        if (local?.inbox.exits.has(name)) return;
        const message: Message = { type: "signal", name, exit: yield* encodeExit(exit) };
        const key = `${topic}/signal/${postgresName(name)}`;
        // A step can send, but only its enclosing workflow can receive.
        // On recovery DBOS skips the step and replays the recorded receive.
        if (!local || DBOS.isInStep()) return yield* send(executionId, message, key);
        // A client may have signaled first. Only the inbox decides the winner.
        yield* Effect.promise(() =>
          local.inOrder(() => transport.send(executionId, message, topic, key)),
        );
        yield* local.inbox.wait(local.instance, { name });
      }),
    scheduleClock: (_, { clock }) =>
      Effect.gen(function* () {
        const { inbox } = yield* currentRun;
        inbox.schedule(clock.deferred.name, clock.duration);
      }),
  });
  return engine;
};
