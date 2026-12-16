import * as Dbos from "@alchemy.run/dbos";
import { DBOS } from "@dbos-inc/dbos-sdk";
import * as Workflows from "alchemy/Workflows";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { Approval, Order, OrderLive } from "./workflows.ts";

const Live = OrderLive.pipe(
  Layer.provideMerge(Dbos.layerDurableObjectEngine()),
  Layer.provide(Dbos.layerObjectHost("Orders")),
);

const main = Effect.gen(function* () {
  const orders = yield* Workflows.RunWorkflow(Order);
  const id = yield* Config.String("ORDER_ID").pipe(Config.withDefault("o-1"));
  const by = yield* Config.String("APPROVED_BY").pipe(Config.withDefault(""));

  const url = yield* Config.Redacted("DATABASE_URL");
  yield* Effect.sync(() =>
    DBOS.setConfig({
      name: "orders",
      applicationVersion: "orders-v1",
      systemDatabaseUrl: Redacted.value(url),
    }),
  );
  yield* Effect.acquireRelease(
    Effect.promise(() => DBOS.launch()),
    () => Effect.promise(() => DBOS.shutdown({ workflowCompletionTimeoutMS: 5_000 })),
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
