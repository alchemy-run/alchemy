import * as Workflows from "alchemy/Workflows";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Activity, DurableClock, DurableDeferred, Workflow } from "effect/workflow";

export const Order = Workflow.make("Order", {
  payload: { id: Schema.String },
  success: Schema.String,
  idempotencyKey: ({ id }) => id,
});

export const Approval = DurableDeferred.make("approval", { success: Schema.String });

export const OrderLive = Workflows.layer(
  Order,
  Effect.fn(function* ({ id }) {
    const by = yield* DurableDeferred.await(Approval);
    yield* Activity.make({
      name: "record-approval",
      execute: Console.log("Approved", id, by),
    });
    yield* DurableClock.sleep({ name: "cool-off", duration: "2 seconds" });
    return `Order ${id} approved by ${by}`;
  }),
);
