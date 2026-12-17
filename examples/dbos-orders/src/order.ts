import * as DBOS from "@alchemy.run/dbos";
import * as Workflows from "alchemy/Workflows";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { Approval, FulfillOrder, Progress, queueName } from "./contracts.ts";

const main = Effect.gen(function* () {
  const id = yield* Config.String("ORDER_ID").pipe(Config.withDefault("order-1"));
  const orders = yield* Workflows.RunWorkflow(FulfillOrder);
  const run = yield* orders.start({ id });
  yield* Console.log("Queued", run.executionId);
  yield* Approval.send(run.executionId, true, id);
  yield* Progress.read(run.executionId, { timeoutSeconds: 30 }).pipe(
    Stream.runForEach((line) => Console.log(line)),
  );
  yield* Console.log("Result", yield* run.result);
});

await main.pipe(
  Effect.provide(DBOS.Workflows.layerRemoteEngine({ queueName }, FulfillOrder)),
  Effect.provide(Layer.unwrap(Effect.map(DBOS.applicationFromEnv, DBOS.Client.layer))),
  Effect.runPromise,
);
