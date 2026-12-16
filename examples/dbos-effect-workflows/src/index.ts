import * as DBOS from "@alchemy.run/dbos";
import * as Workflows from "alchemy/Workflows";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Approval, Order, OrderLive } from "./workflows.ts";

const Live = OrderLive.pipe(
  Layer.provideMerge(DBOS.layerDurableObjectEngine()),
  Layer.provide(DBOS.layerObjectHost("Orders")),
);

const main = Effect.gen(function* () {
  const orders = yield* Workflows.RunWorkflow(Order);
  const id = yield* Config.String("ORDER_ID").pipe(Config.withDefault("o-1"));
  const by = yield* Config.String("APPROVED_BY").pipe(Config.withDefault(""));

  yield* DBOS.launch(
    { name: "orders", systemDatabaseUrl: yield* Config.Redacted("DATABASE_URL") },
    { applicationVersion: "orders-v1" },
  );

  const run = yield* orders.start({ id });
  if (by) {
    yield* run.signal(Approval, by);
    yield* Console.log(yield* run.result);
  } else {
    yield* Console.log(run.executionId, yield* run.status);
  }
});

await main.pipe(Effect.provide(Live), Effect.scoped, Effect.runPromise);
