# @alchemy.run/dbos

Run Alchemy objects on [DBOS Durable Objects](https://docs.dbos.dev/typescript/tutorials/durable-objects).
DBOS keeps each object's state and workflow history in Postgres.

```sh
pnpm add alchemy @alchemy.run/dbos @dbos-inc/dbos-sdk effect
```

Build the host and declare the same classes on every worker before starting
DBOS. Let one worker finish the initial DBOS database migrations before
starting the others. The application owns the DBOS configuration and lifetime.

```ts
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
```

With an empty database the two increments print `2`. Run the program again
against the same database and it prints `4`.

`Dbos.layerObjectHost` provides the same [`ObjectHost`](https://github.com/alchemy-run/alchemy/blob/main/packages/alchemy/src/Workers/ObjectHost.ts)
that Domain and AI use. The host name is the DBOS object type. Use distinct
host names and application versions for applications sharing a DBOS schema.
Each class and key pair, such as
`Counter/visits`, gets its own partition on the `alchemy/App` queue. DBOS
runs one call or callback at a time in a partition. Keep calls between
objects acyclic. A call waits for its `waitUntil` work before releasing
the partition.

A worker can still be executing another worker's calls at shutdown. Give
self-managed workers distinct, stable `executorID` values and allow time for
in-flight workflows to finish with `workflowCompletionTimeoutMS`.

Each call builds a fresh instance. Keep durable data in `DurableObjectState.storage`.
An AI harness must persist its own session history across calls.

Use [`Dbos.layerDurableObjectEngine()`](https://alchemy.run/dbos/compute/effect-workflows)
to run Effect workflows. Each execution keeps its journal in a separate
object. [`@alchemy.run/domain/DBOS`](https://alchemy.run/domain/dbos) provides
`layerDurableObjects()` for Domain models, including their sagas.

A transaction commits its writes and deletions together. Listing keys scans
the object's key names and fetches values for the requested page. Storage
uses `node:v8` for structured values, so use the same runtime across workers
and restarts.

Calls replay as DBOS workflows. DBOS records storage operations, wall-clock
reads and sleeps. Use DBOS steps for external I/O and change
`applicationVersion` when the implementation changes. A scheduled callback
can run on a later version, so keep its name and payload compatible.

Run `pnpm test:integration test/DBOS` from the repo root. The suite starts
its own Postgres database in Docker.
