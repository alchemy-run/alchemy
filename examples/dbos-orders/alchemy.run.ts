import * as DBOS from "@alchemy.run/dbos";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import { queueName, Report } from "./src/contracts.ts";

export default Alchemy.Stack(
  "DBOSOrders",
  { providers: DBOS.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const application = yield* DBOS.applicationFromEnv;
    const orders = yield* DBOS.Queue("Orders", {
      application,
      name: queueName,
      globalConcurrency: 4,
    });
    const schedule = yield* DBOS.Schedule("DailyReport", {
      application,
      workflowName: Report._tag,
      schedule: "0 6 * * *",
      cronTimezone: "America/Sao_Paulo",
      queueName: orders.queueName,
      context: "Daily report",
    });
    return { queue: orders.queueName, report: schedule.scheduleName };
  }),
);
