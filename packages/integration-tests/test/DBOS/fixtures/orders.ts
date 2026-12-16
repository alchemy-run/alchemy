import * as DBOS from "@alchemy.run/dbos";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const Fulfill = DBOS.Workflow("Fulfill", {
  payload: Schema.String,
  success: Schema.Boolean,
  idempotencyKey: (id) => id,
});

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
