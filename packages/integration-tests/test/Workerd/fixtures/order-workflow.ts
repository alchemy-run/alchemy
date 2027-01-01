import * as Workerd from "@alchemy.run/workerd";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";

/**
 * A native Workflow: two steps around a durable sleep, then a wait for an
 * event sent from outside.
 */
export default class Order extends Workerd.Workflow<Order>()(
  "Order",
  { retention: { success: "1 hour", error: "1 hour" } },
  Effect.gen(function* () {
    return Effect.fn(function* (input: { orderId: string }) {
      const charged = yield* Workerd.Workflows.task(
        "charge",
        Effect.succeed(`charged ${input.orderId}`),
      );
      yield* Workerd.Workflows.sleep("settle", "2 seconds");
      const approval = yield* Workerd.Workflows.waitForEvent<{ by: string }>("approval", {
        type: "approved",
        timeout: "5 minutes",
      });
      return {
        charged,
        approvedBy: approval.payload.by,
        runtime: (yield* RuntimeContext).Type,
      };
    });
  }),
) {}
