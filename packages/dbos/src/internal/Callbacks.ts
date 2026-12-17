import { DBOS, type DurableObject } from "@dbos-inc/dbos-sdk";
import type { ObjectStorage } from "alchemy/Workers/ObjectHost";
import { storageCallbacks } from "alchemy/Workers/StorageCallbacks";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

export interface Wake {
  readonly at: number;
}

/** One delayed workflow for the earliest job. It runs in the object's own partition. */
export const makeCallbacks = Effect.fn(function* (
  object: DurableObject,
  queueName: string,
  storage: ObjectStorage,
) {
  const { objectName, objectID, state } = object;
  const alarm = Effect.promise(() => state.get<number | null>("alarm", null));
  const lock = yield* Semaphore.make(1);
  const clock = yield* Clock.Clock;

  // Arm before schedule returns. The caller can time out after that point.
  const arm = Effect.fn(function* (at: number) {
    const current = yield* alarm;
    if (current !== null && current <= at) return;
    // The next version of the app may take this job. It must also outlive
    // the deadline of the workflow that scheduled it.
    yield* Effect.promise(() =>
      DBOS.withWorkflowTimeout(null, () =>
        DBOS.enqueueWorkflowWithOptions(
          {
            queueName,
            queuePartitionKey: objectID,
            objectName,
            objectID,
            workflowName: "dispatch",
            // DBOS measures the delay from enqueue time. Replaying an old
            // clock reading here would add the downtime to the deadline.
            delaySeconds: Math.max(0, at - clock.currentTimeMillisUnsafe()) / 1000,
          },
          { at } satisfies Wake,
        ),
      ),
    );
    yield* Effect.promise(() => state.set("alarm", at));
  }, lock.withPermits(1));

  // Each workflow gets its own callbacks. A normal schedule already knows
  // which handler to wake and needn't scan the object's other jobs.
  let firing = false;
  const jobs = storageCallbacks(storage, {
    // Concurrent schedules must compare and replace the alarm under one lock.
    get: Effect.succeed(null),
    set: (at) => (firing ? rearm : arm(at)),
  });
  // A new version may no longer register every stored handler. Only wake
  // for jobs this instance can run, even if an older job is already due.
  const rearm: Effect.Effect<void> = Effect.flatMap(jobs.next, (at) =>
    at === undefined ? Effect.void : arm(at),
  );

  const fire = Effect.fn(function* ({ at }: Wake) {
    // DBOS may still deliver a wake we superseded with an earlier one.
    if ((yield* alarm) !== at) return;
    yield* Effect.promise(() => state.clear("alarm"));
    firing = true;
    // An interrupted delivery is still due. The current wake has been consumed.
    yield* jobs.fire.pipe(Effect.onInterrupt(() => rearm));
  });
  return { layer: jobs.callbacks, fire };
});
