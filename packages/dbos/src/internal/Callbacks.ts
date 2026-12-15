import { DBOS, type DurableObject } from "@dbos-inc/dbos-sdk";
import type { ObjectStorage } from "alchemy/Workers/ObjectHost";
import { storageCallbacks } from "alchemy/Workers/StorageCallbacks";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

export interface Wake {
  readonly at: number;
}

/** One delayed workflow for the earliest job. It runs in the object's own partition. */
export const makeCallbacks = (object: DurableObject, queueName: string, storage: ObjectStorage) => {
  const { objectName, objectID, state } = object;
  const alarm = Effect.promise(() => state.get<number | null>("alarm", null));

  // A call can schedule several jobs, even in parallel or in a transaction.
  // Choose the wake once, from the jobs that actually committed.
  let changed = false;
  const jobs = storageCallbacks(storage, {
    get: Effect.succeed(null),
    set: () =>
      Effect.sync(() => {
        changed = true;
      }),
  });

  const arm = Effect.gen(function* () {
    if (!changed) return;
    const at = yield* jobs.next;
    if (at === undefined) return;
    const current = yield* alarm;
    if (current !== null && current <= at) return;
    const now = yield* Clock.currentTimeMillis;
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
            delaySeconds: Math.max(0, at - now) / 1000,
          },
          { at } satisfies Wake,
        ),
      ),
    );
    yield* Effect.promise(() => state.set("alarm", at));
  });

  const fire = Effect.fn(function* ({ at }: Wake) {
    // DBOS may still deliver a wake we superseded with an earlier one.
    if ((yield* alarm) !== at) return;
    yield* Effect.promise(() => state.clear("alarm"));
    changed = true;
    yield* jobs.fire;
  });
  return { layer: jobs.callbacks, fire, arm };
};
