import * as DBOS from "@alchemy.run/dbos";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";

class Counter extends DBOS.DurableObject<Counter>()(
  "Counter",
  Effect.gen(function* () {
    const { storage } = yield* DBOS.DurableObjectState;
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
  yield* DBOS.launch(
    { name: "counters", systemDatabaseUrl: yield* Config.Redacted("DATABASE_URL") },
    { applicationVersion: "counters-v1" },
  );

  const visits = counters.getByName("visits");
  yield* Effect.all([visits.increment(), visits.increment()], { concurrency: 2 });
  yield* Console.log(yield* visits.read());
});

await main.pipe(Effect.provide(DBOS.layerObjectHost("App")), Effect.scoped, Effect.runPromise);
