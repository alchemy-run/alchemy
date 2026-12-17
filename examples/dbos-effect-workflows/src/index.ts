import * as DBOS from "@alchemy.run/dbos";
import * as Workflows from "alchemy/Workflows";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Approval, Order, OrderLive } from "./workflows.ts";

const Engine =
  process.env.ENGINE === "durable-object"
    ? DBOS.Workflows.layerDurableObjectEngine().pipe(Layer.provide(DBOS.layerObjectHost("Orders")))
    : DBOS.Workflows.NativeEngine;
const Live = OrderLive.pipe(Layer.provideMerge(Engine));

const main = Effect.gen(function* () {
  const orders = yield* Workflows.RunWorkflow(Order);
  const id = yield* Config.String("ORDER_ID").pipe(Config.withDefault("o-1"));
  const by = yield* Config.String("APPROVED_BY").pipe(Config.withDefault(""));

  yield* DBOS.launch(
    { name: "orders", systemDatabaseUrl: yield* Config.Redacted("DATABASE_URL") },
    {
      applicationVersion: "orders-v1",
      executorID: "orders-1",
      workflowCompletionTimeoutMS: 500,
      logLevel: "error",
    },
  );

  const previous = orders.get(yield* Order.executionId({ id }));
  const run =
    (yield* previous.status)._tag === "NotStarted" ? yield* orders.start({ id }) : previous;
  if (by) {
    yield* run.signal(Approval, by);
    yield* Console.log(yield* run.result);
  } else {
    yield* Console.log(run.executionId, yield* run.status);
  }
});

await main.pipe(Effect.provide(Live), Effect.scoped, Effect.runPromise);
