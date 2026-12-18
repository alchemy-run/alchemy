import * as Workerd from "@alchemy.run/workerd";
import * as Workflows from "alchemy/Workflows";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Activity, DurableClock, DurableDeferred, Workflow } from "effect/workflow";

export const Receipts = Workerd.R2.Bucket("Receipts");

/** An order waits for approval, is charged, cools off, and is shipped. */
export const Order = Workflow.make("Order", {
  payload: { id: Schema.String, amount: Schema.Number },
  success: Schema.String,
  idempotencyKey: ({ id }) => id,
});

/** Completed from outside, by whoever approves the order. */
export const Approval = DurableDeferred.make("approval", { success: Schema.String });

export const OrderLive = Workflows.layer(
  Order,
  Effect.gen(function* () {
    // Bindings resolve once, when the Worker starts; the steps use them.
    const receipts = yield* Workerd.R2.WriteBucket(Receipts);

    return Effect.fn(function* ({ id, amount }) {
      // The run stops here, using no compute, until someone approves it.
      const approvedBy = yield* DurableDeferred.await(Approval);

      yield* Activity.make({
        name: "charge",
        execute: receipts
          .put(`${id}.txt`, `charged ${amount}, approved by ${approvedBy}`)
          .pipe(Effect.orDie),
      });

      // A durable sleep: the run's object is woken by its alarm.
      yield* DurableClock.sleep({ name: "cool-off", duration: "10 seconds" });

      return yield* Activity.make({
        name: "ship",
        success: Schema.String,
        execute: Effect.succeed(`order ${id} shipped`),
      });
    });
  }),
);
