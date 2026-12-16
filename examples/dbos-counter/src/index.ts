import * as Dbos from "@alchemy.run/dbos";
import { DBOS } from "@dbos-inc/dbos-sdk";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

class Counter extends Dbos.DurableObject<Counter>()(
  "Counter",
  Effect.gen(function* () {
    const { storage } = yield* Dbos.DurableObjectState;
    const read = () => storage.get<number>("count").pipe(Effect.map((n) => n ?? 0));

    return {
      read,
      increment: Effect.fn(function* (by = 1) {
        const count = (yield* read()) + by;
        yield* storage.put("count", count);
        return count;
      }),
    };
  }),
) {}

const main = Effect.gen(function* () {
  const counters = yield* Counter;
  yield* launch;

  const visits = counters.getByName("visits");
  yield* Effect.all([visits.increment(), visits.increment()], { concurrency: 2 });
  yield* Console.log(yield* visits.read());
});

const launch = Effect.gen(function* () {
  const url = yield* Config.Redacted("DATABASE_URL");
  yield* Effect.sync(() =>
    DBOS.setConfig({
      name: "counters",
      applicationVersion: "counters-v1",
      systemDatabaseUrl: Redacted.value(url),
    }),
  );
  yield* Effect.acquireRelease(
    Effect.promise(() => DBOS.launch()),
    () => Effect.promise(() => DBOS.shutdown({ workflowCompletionTimeoutMS: 5_000 })),
  );
});

await main.pipe(Effect.provide(Dbos.layerObjectHost("App")), Effect.scoped, Effect.runPromise);
