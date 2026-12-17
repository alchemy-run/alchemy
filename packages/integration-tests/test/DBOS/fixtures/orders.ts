import * as DBOS from "@alchemy.run/dbos";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { DurableDeferred, Workflow } from "effect/workflow";

export const Fulfill = Workflow.make("Fulfill", {
  payload: { id: Schema.String },
  success: Schema.Boolean,
  idempotencyKey: ({ id }) => id,
});

export const Parallel = Workflow.make("Parallel", {
  payload: { id: Schema.String },
  success: Schema.String,
  idempotencyKey: ({ id }) => id,
});

export const Continue = DurableDeferred.make("Continue", { success: Schema.String });
export const Approval = DBOS.Topic("approval", Schema.NullOr(Schema.Boolean));
export const Stage = DBOS.Event("stage", Schema.String);
export const Progress = DBOS.DurableStream("progress", Schema.String);

export class Counter extends DBOS.DurableObject<Counter>()(
  "Counter/remote",
  Effect.gen(function* () {
    const { storage } = yield* DBOS.DurableObjectState;
    return {
      increment: Effect.fn(function* () {
        const next = ((yield* storage.get<number>("visits")) ?? 0) + 1;
        yield* storage.put("visits", next);
        return next;
      }),
    };
  }),
) {}
