import * as DBOS from "@alchemy.run/dbos";
import * as Workflows from "alchemy/Workflows";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { Activity } from "effect/workflow";
import { Approval, FulfillOrder, Progress, Report } from "./contracts.ts";

const FulfillOrderLive = Workflows.layer(
  FulfillOrder,
  Effect.fn(function* ({ id }) {
    yield* Progress.write("Waiting for approval");
    const decision = yield* Approval.receive({ timeoutSeconds: 300 });
    const status = Option.isNone(decision) ? "Expired" : decision.value ? "Approved" : "Declined";
    yield* Activity.make({ name: "RecordDecision", execute: Console.log(id, status) });
    yield* Progress.write(status);
    yield* Progress.close;
    return status;
  }, Effect.orDie),
);

const ReportLive = Workflows.layer(Report, ({ scheduledAt, context }) =>
  Activity.make({ name: "PrintReport", execute: Console.log(context, scheduledAt.toISOString()) }),
);

await DBOS.runWorker(
  Layer.merge(FulfillOrderLive, ReportLive).pipe(Layer.provide(DBOS.Workflows.NativeEngine)),
  { runMigrations: false },
);
