import * as DBOS from "@alchemy.run/dbos";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { Approval, FulfillOrder, Progress, queueName } from "./contracts.ts";

const main = Effect.gen(function* () {
  const id = yield* Config.String("ORDER_ID").pipe(Config.withDefault("order-1"));
  const run = yield* DBOS.enqueue(FulfillOrder, { id }, { queueName });
  yield* Console.log("Queued", run.workflowID);
  yield* Approval.send(run.workflowID, true, id);
  yield* Progress.read(run.workflowID, { timeoutSeconds: 30 }).pipe(
    Stream.runForEach((line) => Console.log(line)),
  );
  yield* Console.log("Result", yield* run.result);
});

await main.pipe(
  Effect.provide(Layer.unwrap(Effect.map(DBOS.applicationFromEnv, DBOS.Client.layer))),
  Effect.runPromise,
);
