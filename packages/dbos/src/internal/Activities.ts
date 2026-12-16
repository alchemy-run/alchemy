import { DBOS, type StepConfig } from "@dbos-inc/dbos-sdk";
import {
  CurrentActivity,
  decodeExit,
  encodeExit,
  intoStoredResult,
  makeCurrentActivity,
} from "alchemy/WorkflowEncoding";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Activity, Workflow, WorkflowEngine } from "effect/workflow";
import { makeInbox, type Wait } from "./Inbox.ts";
import { makeStepOrder } from "./StepOrder.ts";

/**
 * Annotate an Activity with a native timeout or retry policy. DBOS retries
 * defects that escape the step. Use Activity.retry for declared failures.
 */
export const ActivityStepConfig = Context.Reference<Omit<StepConfig, "name"> | undefined>(
  "alchemy/DBOS/Workflows/ActivityStepConfig",
  { defaultValue: () => undefined },
);

export const makeRun = (instance: WorkflowEngine.WorkflowInstance["Service"]) => {
  const inOrder = makeStepOrder();
  return {
    instance,
    inOrder,
    inbox: makeInbox(inOrder),
    // Explicit resume re-enters the handler in the same SDK workflow. DBOS
    // handles process recovery itself, so ordinary runs need no local cache.
    completed: Context.get(instance.workflow.annotations, Workflow.SuspendOnFailure)
      ? new Map<string, string>()
      : undefined,
  };
};

type Run = ReturnType<typeof makeRun>;

export class CurrentRun extends Context.Service<CurrentRun, Run>()("alchemy/DBOS/CurrentRun") {}

export const currentRun = Effect.flatMap(Effect.serviceOption(CurrentRun), (run) =>
  Option.isSome(run)
    ? Effect.succeed(run.value)
    : Effect.die(new Error("Expected a native DBOS workflow")),
);

type Step = { readonly exit: string } | { readonly wait?: Wait };

const executeStep = (
  run: Run,
  context: Context.Context<never>,
  activity: Activity.Any,
  attempt: number,
  signal: AbortSignal,
) => {
  const { workflow, executionId } = run.instance;
  const instance = WorkflowEngine.WorkflowInstance.initial(workflow, executionId);
  instance.interrupted = run.instance.interrupted;
  const services = context.pipe(
    Context.add(WorkflowEngine.WorkflowInstance, instance),
    Context.add(Activity.CurrentAttempt, attempt),
    Context.add(CurrentActivity, makeCurrentActivity(workflow._tag, executionId, activity.name)),
  );
  const { cancelSignal, timeoutSignal } = DBOS.stepStatus!;
  const abort = AbortSignal.any([signal, cancelSignal, ...(timeoutSignal ? [timeoutSignal] : [])]);

  // The handler registered all the activity's services. Effect's low-level
  // activity contract erases those requirements and the error schema.
  const effect: Effect.Effect<Step, never, WorkflowEngine.WorkflowInstance> =
    activity.executeEncoded.pipe(
      intoStoredResult,
      Effect.flatMap((result): Effect.Effect<Step> => {
        if (result._tag === "Complete")
          return Effect.map(encodeExit(result.exit), (exit) => ({ exit }));
        // DBOS only receives messages outside steps. Checkpoint the pending
        // wait, then retry the activity with the answer in its inbox.
        for (const name of instance.awaitedDeferreds.keys()) {
          if (!run.inbox.exits.has(name)) return Effect.succeed({ wait: run.inbox.request(name) });
        }
        return Effect.succeed({});
      }),
    );
  return Effect.runPromiseWith(services)(effect, { signal: abort });
};

export const activityExecute: WorkflowEngine.Encoded["activityExecute"] = (activity, attempt) =>
  Effect.gen(function* () {
    const run = yield* currentRun;
    const context = yield* Effect.context<never>();
    const config = Context.get(activity.annotations, ActivityStepConfig);
    const capture = Context.get(run.instance.workflow.annotations, Workflow.CaptureDefects);
    const name = `${activity.name}/${attempt}`;
    const cached = run.completed?.get(name);
    if (cached !== undefined) return new Workflow.Complete({ exit: yield* decodeExit(cached) });

    for (let generation = 0; ; generation++) {
      const stepName = generation === 0 ? name : `${name}/resumed-${generation}`;
      const step = yield* Effect.promise((signal) =>
        run.inOrder(() =>
          DBOS.runStep(() => executeStep(run, context, activity, attempt, signal), {
            retriesAllowed: !capture,
            ...config,
            name: stepName,
          }),
        ),
      );
      if ("exit" in step) {
        run.completed?.set(name, step.exit);
        return new Workflow.Complete({ exit: yield* decodeExit(step.exit) });
      }
      yield* run.inbox.wait(run.instance, step.wait);
    }
  });

export const deferredResult: WorkflowEngine.Encoded["deferredResult"] = (deferred) =>
  Effect.gen(function* () {
    const { instance, inbox } = yield* currentRun;
    const cached = inbox.exits.get(deferred.name);
    if (cached) return Option.some(cached);
    // A race probes for its winner before starting the activities. Their
    // recorded completion order decides the winner on replay.
    if (deferred.name.startsWith("raceAll/") || DBOS.isInStep()) return Option.none();
    return Option.some(yield* inbox.wait(instance, inbox.request(deferred.name)));
  });
