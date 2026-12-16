import * as DBOS from "@alchemy.run/dbos";
import * as Schema from "effect/Schema";
import { Workflow } from "effect/workflow";

export const queueName = "orders";

export const FulfillOrder = Workflow.make("FulfillOrder", {
  payload: { id: Schema.String },
  success: Schema.String,
  idempotencyKey: ({ id }) => id,
});

export const Approval = DBOS.Topic("approval", Schema.Boolean);
export const Progress = DBOS.DurableStream("progress", Schema.String);

export const Report = Workflow.make("Report", {
  payload: { scheduledAt: Schema.DateFromString, context: Schema.String },
  idempotencyKey: ({ scheduledAt }) => scheduledAt.toISOString(),
});
