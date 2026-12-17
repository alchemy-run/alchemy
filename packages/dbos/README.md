# @alchemy.run/dbos

Run [Durable Objects](https://alchemy.run/dbos) and [Effect workflows](https://alchemy.run/dbos/compute/effect-workflows)
on Postgres. Manage [queues, schedules and workers](https://alchemy.run/dbos/compute/workers)
in an Alchemy stack.

```sh
pnpm add alchemy @alchemy.run/dbos @dbos-inc/dbos-sdk effect @effect/platform-node
```

The Alchemy CLI uses `@effect/platform-node` to deploy stacks from Node.js.

## Durable Objects

Build the host and declare the same classes on every worker before starting
DBOS. Let one worker finish the initial DBOS database migrations before
starting the others. If the application already launches DBOS, keep its lifecycle and omit the call to `DBOS.launch`.

```ts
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
```

With an empty database the two increments print `2`. Run the program again
against the same database and it prints `4`.

`DBOS.layerObjectHost` provides the same [`ObjectHost`](https://github.com/alchemy-run/alchemy/blob/main/packages/alchemy/src/Workers/ObjectHost.ts)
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

Use [`DBOS.Workflows.layerDurableObjectEngine()`](https://alchemy.run/dbos/compute/effect-workflows)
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

## Effect workflows

Use one workflow definition with either engine. The native engine registers
each workflow with the DBOS SDK. The Durable Object engine keeps a journal
in one object per execution. [Try both engines](https://github.com/alchemy-run/alchemy/tree/main/examples/dbos-effect-workflows)
by changing the Layer.

```ts
import * as DBOS from "@alchemy.run/dbos";
import * as Workflows from "alchemy/Workflows";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Activity, Workflow } from "effect/workflow";

const Double = Workflow.make("Double", {
  payload: { n: Schema.Number },
  success: Schema.Number,
  idempotencyKey: ({ n }) => String(n),
});

const DoubleLive = Workflows.layer(Double, ({ n }) =>
  Activity.make({ name: "Multiply", success: Schema.Number, execute: Effect.succeed(n * 2) }),
);

const Worker = DoubleLive.pipe(Layer.provide(DBOS.Workflows.NativeEngine));
```

Pass `Worker` to `DBOS.runWorker`. A producer can start the same workflow over
a queue with a [remote engine](https://alchemy.run/dbos/compute/native-workflows).

```ts
const producer = Effect.gen(function* () {
  const doubles = yield* Workflows.RunWorkflow(Double);
  const run = yield* doubles.start({ n: 21 });
  return yield* run.result;
}).pipe(
  Effect.provide(DBOS.Workflows.layerRemoteEngine({ queueName: "jobs" }, Double)),
  Effect.provide(DBOS.Client.layer(application)),
);
```

The [orders example](https://github.com/alchemy-run/alchemy/tree/main/examples/dbos-orders)
provisions a queue and a daily schedule, sends an approval and streams progress.

Set an explicit application version on each release. Keep old workers available
while their workflows finish. For multiple stages use separate system schemas.

## Tests

Run `pnpm test:integration test/DBOS` from the repo root. The suite starts
its own Postgres database in Docker.
