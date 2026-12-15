# @alchemy.run/dbos

Run Alchemy's [`ObjectHost`](https://github.com/alchemy-run/alchemy/blob/main/packages/alchemy/src/Workers/ObjectHost.ts) on
[DBOS Durable Objects](https://docs.dbos.dev/typescript/tutorials/durable-objects).
DBOS keeps the objects and their workflow history in Postgres.

```sh
pnpm add alchemy @alchemy.run/dbos @dbos-inc/dbos-sdk effect
```

Build the host and declare the same classes on every worker before starting
DBOS. Let one worker finish the initial DBOS database migrations before
starting the others. The application owns the DBOS configuration and lifetime.

```ts
import { layerObjectHost } from "@alchemy.run/dbos";
import { DBOS } from "@dbos-inc/dbos-sdk";
import { ObjectHost, ObjectState } from "alchemy/Workers/ObjectHost";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

const Counter = Effect.gen(function* () {
  const { storage } = yield* ObjectState;
  return {
    add: Effect.fn(function* (by: number) {
      const count = ((yield* storage.get<number>("count")) ?? 0) + by;
      yield* storage.put("count", count);
      return count;
    }),
  };
});

const program = Effect.gen(function* () {
  const objects = yield* ObjectHost;
  const counters = yield* objects.declare("Counter", Counter);

  const url = yield* Config.Redacted("DATABASE_URL");
  yield* Effect.sync(() =>
    DBOS.setConfig({
      name: "example",
      applicationVersion: "1",
      systemDatabaseUrl: Redacted.value(url),
    }),
  );
  yield* Effect.acquireRelease(
    Effect.promise(() => DBOS.launch()),
    () => Effect.promise(() => DBOS.shutdown()),
  );

  return yield* counters.getByName("visits").add!(1);
});

await program.pipe(Effect.provide(layerObjectHost("App")), Effect.scoped, Effect.runPromise);
```

The host name is the DBOS object type. Use distinct host names for
applications sharing a DBOS schema. Each class and key pair, such as
`Counter/visits`, gets its own partition on the `alchemy/App` queue. DBOS
runs one call or callback at a time in a partition. Keep calls between
objects acyclic. A call waits for its `waitUntil` work before releasing
the partition.

Each call builds a fresh instance. Keep durable data in `ObjectState.storage`.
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
