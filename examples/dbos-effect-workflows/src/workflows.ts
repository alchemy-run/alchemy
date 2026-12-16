import * as DBOS from "@alchemy.run/dbos";
import * as Workflows from "alchemy/Workflows";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Activity, DurableClock, DurableDeferred, Workflow } from "effect/workflow";

export const Order = Workflow.make("Order", {
  payload: { id: Schema.String },
  success: Schema.String,
  idempotencyKey: ({ id }) => id,
});

export const Approval = DurableDeferred.make("approval", { success: Schema.String });

class Receipt extends DBOS.DurableObject<Receipt>()(
  "Receipt",
  Effect.gen(function* () {
    const { storage } = yield* DBOS.DurableObjectState;
    return {
      record: (by: string) => storage.put("approvedBy", by),
    };
  }),
) {}

export const OrderLive = Workflows.layer(
  Order,
  Effect.gen(function* () {
    const receipts = yield* Receipt;
    return Effect.fn(function* ({ id }) {
      const by = yield* DurableDeferred.await(Approval);

      // Retrying the same order writes the same value to the same key.
      yield* Activity.make({
        name: "record-approval",
        execute: receipts.getByName(id).record(by).pipe(Effect.orDie),
      });

      yield* DurableClock.sleep({
        name: "cool-off",
        duration: "2 seconds",
        inMemoryThreshold: 0,
      });

      return `Order ${id} approved by ${by}`;
    });
  }),
);
