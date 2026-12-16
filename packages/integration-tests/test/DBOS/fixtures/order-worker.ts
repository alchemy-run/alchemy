import * as DBOS from "@alchemy.run/dbos";
import { NodePostgresDataSource } from "@dbos-inc/node-pg-datasource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { Approval, Counter, Fulfill, Progress, Stage } from "./orders.ts";

await DBOS.runWorker(
  Effect.gen(function* () {
    const { systemDatabaseUrl } = yield* DBOS.applicationFromEnv;
    const data = new NodePostgresDataSource("orders", {
      connectionString: Redacted.value(systemDatabaseUrl),
    });
    yield* Counter;
    yield* Fulfill.register(
      Effect.fn(function* (id) {
        const reserve = Effect.tryPromise(async () => {
          await data.client.query("UPDATE orders SET reserved = reserved + 1 WHERE id = $1", [id]);
        });
        yield* DBOS.transaction(data, { name: "Reserve" }, reserve);
        yield* Progress.write("reserved");
        yield* DBOS.step(
          "Pack",
          Effect.sync(() => {
            // Abrupt exit after committing the reservation, before finishing this step.
            if (process.env.CRASH === "yes") process.exit(73);
          }),
        );
        yield* Stage.set("packed");
        const approval = yield* Approval.receive({ timeoutSeconds: 15 });
        if (Option.isNone(approval)) return yield* Effect.die("approval timed out");
        const approved = approval.value === true;
        if (!approved) {
          yield* DBOS.transaction(
            data,
            { name: "Rollback" },
            reserve.pipe(Effect.andThen(Effect.fail(new Error("declined")))),
          ).pipe(Effect.flip);
        }
        yield* Progress.write(approved ? "shipped" : "declined");
        yield* Progress.close;
        return approved;
      }),
    );
  }).pipe(Effect.provide(DBOS.layerObjectHost("Store"))),
  { logLevel: "error", runMigrations: false },
);
