import * as DBOS from "@alchemy.run/dbos";
import { NodePostgresDataSource } from "@dbos-inc/node-pg-datasource";
import * as Workflows from "alchemy/Workflows";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { Activity, DurableClock, DurableDeferred, Workflow } from "effect/workflow";
import { Approval, Continue, Counter, Fulfill, Parallel, Progress, Stage } from "./orders.ts";

// Exit after checkpointing the preceding operations. A second process
// with the same executor ID recovers this workflow from Postgres.
const crash = Activity.make({
  name: "Crash",
  execute: Effect.sync(() => {
    if (process.env.CRASH === "yes") process.exit(73);
  }),
});

const step = (name: string, value: string, millis = 0) =>
  Activity.make({
    name,
    success: Schema.String,
    execute:
      process.env.CRASH === "yes"
        ? Effect.sleep(millis).pipe(Effect.as(value))
        : Effect.die(new Error(`Repeated ${name} on recovery`)),
  });

const Child = Workflow.make("Child", {
  payload: { id: Schema.String },
  success: Schema.String,
  idempotencyKey: ({ id }) => id,
});
const ChildLive = Workflows.layer(Child, ({ id }) => step("lookup", id, Number(id) * 150));

const ParallelLive = Workflows.layer(
  Parallel,
  Effect.fn(function* () {
    // Continuations must follow the recorded completion order even when
    // every activity and child can return immediately on recovery.
    const results = yield* Effect.forEach(
      [3, 2, 1, 0],
      (n) =>
        step(`fetch-${n}`, String(n), n * 150).pipe(
          Effect.flatMap((id) => Child.execute({ id })),
          Effect.tap(() => Effect.sleep((3 - n) * 50)),
          Effect.flatMap((value) => step(`store-${n}`, value)),
        ),
      { concurrency: "unbounded" },
    );
    const winner = yield* Activity.raceAll("winner", [
      step("slow", "slow", 2_000),
      step("fast", "fast"),
    ]);
    // A timer wakes a receive that is already waiting for the signal.
    // On replay both messages are immediately available.
    const [by] = yield* Effect.all(
      [
        DurableDeferred.await(Continue),
        DurableClock.sleep({ name: "notify", duration: "100 millis" }).pipe(
          Effect.andThen(Stage.set("waiting")),
          Effect.orDie,
        ),
      ],
      { concurrency: "unbounded" },
    );
    yield* crash;
    return `${results.join(",")}:${winner}:${by}`;
  }),
);

await DBOS.runWorker(
  Effect.gen(function* () {
    const { systemDatabaseUrl } = yield* DBOS.applicationFromEnv;
    const data = new NodePostgresDataSource("orders", {
      connectionString: Redacted.value(systemDatabaseUrl),
    });
    yield* Counter;
    const FulfillLive = Workflows.layer(
      Fulfill,
      Effect.fn(function* ({ id }) {
        const reserve = Effect.tryPromise(async () => {
          await data.client.query("UPDATE orders SET reserved = reserved + 1 WHERE id = $1", [id]);
        });
        yield* DBOS.transaction(data, { name: "Reserve" }, reserve);
        yield* Progress.write("reserved");
        yield* crash;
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
      }, Effect.orDie),
    );
    yield* Layer.build(
      Layer.mergeAll(FulfillLive, ChildLive, ParallelLive).pipe(
        Layer.provide(DBOS.Workflows.NativeEngine),
      ),
    );
  }).pipe(Effect.provide(DBOS.layerObjectHost("Store"))),
  { logLevel: "error", runMigrations: false },
);
