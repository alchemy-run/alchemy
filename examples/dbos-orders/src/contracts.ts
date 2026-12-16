import * as DBOS from "@alchemy.run/dbos";
import * as Schema from "effect/Schema";

export const queueName = "orders";

export const FulfillOrder = DBOS.Workflow("FulfillOrder", {
  payload: Schema.Struct({ id: Schema.String }),
  success: Schema.String,
  idempotencyKey: ({ id }) => id,
});

export const Approval = DBOS.Topic("approval", Schema.Boolean);
export const Progress = DBOS.DurableStream("progress", Schema.String);
