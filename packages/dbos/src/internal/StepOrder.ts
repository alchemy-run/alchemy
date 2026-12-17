import { DBOS, type StepReservation } from "@dbos-inc/dbos-sdk";

// DBOS assigns step IDs by position. A replayed operation can finish earlier
// than it did on the first run, changing the order of subsequent steps. Give
// each completion a slot at dispatch time, then record which branch continued
// next. A sequential operation leaves its slot unused (no extra round trip).
interface Completion {
  readonly order: StepReservation;
  readonly released: PromiseWithResolvers<void>;
  parallel: boolean;
  next?: Promise<number>;
}

export const makeStepOrder = () => {
  const queue: Completion[] = [];
  return async <A>(execute: () => Promise<A>): Promise<A> => {
    const order = DBOS.reserveStep();
    if (queue.length === 1) queue[0]!.parallel = true;
    queue.push({ order, released: Promise.withResolvers(), parallel: queue.length > 0 });

    // Rejections too must wait their turn: a losing activity may already
    // have been interrupted and checkpointed when the worker restarts.
    const outcome = await execute().then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    for (;;) {
      const slot = queue[0]!;
      if (slot.parallel) {
        slot.next ??= slot.order.run(async () => order.stepID, { name: "alchemy/next" });
        if ((await slot.next) !== order.stepID) {
          await slot.released.promise;
          continue;
        }
      }
      queue.shift();
      slot.released.resolve();
      if ("error" in outcome) throw outcome.error;
      return outcome.value;
    }
  };
};

export type StepOrder = ReturnType<typeof makeStepOrder>;
