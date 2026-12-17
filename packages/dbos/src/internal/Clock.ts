import { DBOS } from "@dbos-inc/dbos-sdk";
import type * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type { StepOrder } from "./StepOrder.ts";

// Replay Effect clock reads and sleeps on the DBOS workflow timeline.
export const workflowClock = (clock: Clock.Clock, inOrder?: StepOrder): Clock.Clock => {
  // Inside an activity the whole step is already checkpointed. DBOS only
  // allows reserving another step from the workflow itself.
  const checkpoint = <A>(operation: () => Promise<A>) =>
    Effect.promise(() => (inOrder && DBOS.isInWorkflow() ? inOrder(operation) : operation()));
  const now = checkpoint(() => DBOS.now());
  return {
    currentTimeMillis: now,
    currentTimeNanos: Effect.map(now, (ms) => BigInt(ms) * 1_000_000n),
    currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe(),
    currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
    monotonicTimeNanos: clock.monotonicTimeNanos,
    monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
    sleep: (duration) =>
      Duration.isFinite(duration)
        ? checkpoint(() => DBOS.sleep(Duration.toMillis(duration)))
        : Effect.never,
  };
};
