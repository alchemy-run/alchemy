import * as DBOS from "@alchemy.run/dbos";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Approval, FulfillOrder, Progress } from "./contracts.ts";

await DBOS.runWorker(
  Effect.gen(function* () {
    yield* FulfillOrder.register(
      Effect.fn(function* ({ id }) {
        yield* Progress.write("Waiting for approval");
        const decision = yield* Approval.receive({ timeoutSeconds: 300 });
        const status = Option.isNone(decision)
          ? "Expired"
          : decision.value
            ? "Approved"
            : "Declined";
        yield* DBOS.step("RecordDecision", Console.log(id, status));
        yield* Progress.write(status);
        yield* Progress.close;
        return status;
      }),
    );
    yield* DBOS.scheduledWorkflow("Report", Schema.String, (date, title) =>
      DBOS.step("PrintReport", Console.log(title, date.toISOString())),
    );
  }),
  { runMigrations: false },
);
