import * as DBOS from "@alchemy.run/dbos";
import * as Docker from "@alchemy.run/docker";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Workflows from "alchemy/Workflows";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import pg from "pg";
import { postgres } from "./fixtures/host.ts";
import {
  Approval,
  Continue,
  Counter,
  Fulfill,
  Parallel,
  Progress,
  Stage,
} from "./fixtures/orders.ts";

const { test } = Test.make({ providers: Docker.providers() });

const makeWorker = Effect.fn(function* (application: DBOS.Application) {
  const path = yield* Path.Path;
  return (crash: boolean) =>
    ChildProcess.make("node", [path.join(import.meta.dirname, "fixtures/order-worker.ts")], {
      env: {
        DBOS_APPLICATION_NAME: application.name,
        DBOS_SYSTEM_DATABASE_URL: application.systemDatabaseUrl,
        DBOS_APPLICATION_VERSION: "v1",
        DBOS_EXECUTOR_ID: "store-1",
        CRASH: crash ? "yes" : "no",
      },
      extendEnv: true,
      stderr: "inherit",
      stdout: "inherit",
      forceKillAfter: "15 seconds",
    });
});

test.provider(
  "commits orders with their workflow, recovers a stopped worker and resumes a stream",
  (stack) =>
    Effect.gen(function* () {
      const systemDatabaseUrl = yield* postgres(stack);
      const application = { name: "store", systemDatabaseUrl };
      yield* DBOS.migrate(application);
      const worker = yield* makeWorker(application);
      yield* Effect.gen(function* () {
        const client = yield* DBOS.Client;
        const tx = yield* Effect.acquireRelease(
          Effect.tryPromise(async () => {
            const connection = new pg.Client({
              connectionString: Redacted.value(systemDatabaseUrl),
            });
            await connection.connect();
            return connection;
          }),
          (connection) => Effect.promise(() => connection.end()),
        );
        const sql = (query: string) => Effect.tryPromise(() => tx.query(query));
        yield* sql("CREATE TABLE orders (id text PRIMARY KEY, reserved integer DEFAULT 0)");
        const queueName = "orders";
        yield* Effect.tryPromise(() =>
          client.registerQueue(queueName, { minPollingIntervalMs: 50 }),
        );
        const producer = (transaction?: DBOS.TransactionClient) =>
          Workflows.RunWorkflow(Fulfill).pipe(
            Effect.provide(DBOS.Workflows.layerRemoteEngine({ queueName, transaction }, Fulfill)),
          );
        const orders = yield* producer();
        const place = Effect.gen(function* () {
          yield* sql("BEGIN");
          yield* sql("INSERT INTO orders (id) VALUES ('one')");
          const transactional = yield* producer(tx);
          return yield* transactional.start({ id: "one" });
        });

        const cancelled = yield* place;
        expect(yield* cancelled.status).toEqual({ _tag: "NotStarted" });
        yield* sql("ROLLBACK");
        expect(yield* cancelled.status).toEqual({ _tag: "NotStarted" });
        expect((yield* sql("SELECT * FROM orders")).rows).toHaveLength(0);

        const order = yield* place;
        yield* sql("COMMIT");
        expect((yield* Effect.promise(() => client.getWorkflow(order.executionId)))?.status).toBe(
          "ENQUEUED",
        );
        const first = yield* worker(true);
        expect(yield* first.exitCode.pipe(Effect.timeout("30 seconds"))).toBe(73);
        expect((yield* Effect.promise(() => client.getWorkflow(order.executionId)))?.status).toBe(
          "PENDING",
        );

        // Both the rollback and the committed message happen while the worker is offline.
        yield* sql("BEGIN");
        yield* Approval.sendInTransaction(tx, order.executionId, false);
        yield* sql("ROLLBACK");
        yield* sql("BEGIN");
        yield* Approval.sendInTransaction(tx, order.executionId, true);
        yield* sql("COMMIT");
        yield* worker(false);
        expect(yield* order.result.pipe(Effect.timeout("30 seconds"))).toBe(true);
        const duplicate = yield* orders.start({ id: "one" });
        expect(duplicate.executionId).toBe(order.executionId);
        expect(yield* orders.get(order.executionId).result).toBe(true);
        expect(yield* Stage.get(order.executionId)).toEqual(Option.some("packed"));
        const read = (offset: number) =>
          Progress.read(order.executionId, { offset, timeoutSeconds: 5 }).pipe(Stream.runCollect);
        expect(yield* read(0)).toEqual(["reserved", "shipped"]);
        expect(yield* read(1)).toEqual(["shipped"]);

        yield* sql("INSERT INTO orders (id) VALUES ('two')");
        const next = yield* orders.start({ id: "two" });
        yield* Approval.send(next.executionId, null);
        expect(yield* next.result.pipe(Effect.timeout("20 seconds"))).toBe(false);
        expect((yield* sql("SELECT reserved FROM orders ORDER BY id")).rows).toEqual([
          { reserved: 1 },
          { reserved: 1 },
        ]);

        const counts = yield* Effect.gen(function* () {
          const counters = yield* Counter;
          const key = counters.getByName("visits/\\\0");
          return yield* Effect.all([key.increment(), key.increment()], { concurrency: 2 });
        }).pipe(Effect.provide(DBOS.layerRemoteObjectHost("Store")));
        expect(counts.sort()).toEqual([1, 2]);
      }).pipe(Effect.provide(DBOS.Client.layer(application)), Effect.scoped);
      yield* stack.destroy();
    }),
  { timeout: 120_000, tags: ["provider:dbos", "provider:docker", "local"] },
);

test.provider(
  "replays parallel activities, child workflows, races and waits after a process exits",
  (stack) =>
    Effect.gen(function* () {
      const systemDatabaseUrl = yield* postgres(stack);
      const application = { name: "store", systemDatabaseUrl };
      yield* DBOS.migrate(application);
      const worker = yield* makeWorker(application);
      yield* Effect.gen(function* () {
        const client = yield* DBOS.Client;
        const queueName = "parallel";
        yield* Effect.tryPromise(() =>
          client.registerQueue(queueName, { minPollingIntervalMs: 50 }),
        );
        const jobs = yield* Workflows.RunWorkflow(Parallel).pipe(
          Effect.provide(DBOS.Workflows.layerRemoteEngine({ queueName }, Parallel)),
        );
        const job = yield* jobs.start({ id: "parallel" });
        const first = yield* worker(true);
        expect(
          yield* Stage.get(job.executionId, { timeoutSeconds: 20, pollingIntervalMs: 100 }),
        ).toEqual(Option.some("waiting"));
        yield* job.signal(Continue, "sam");
        expect(yield* first.exitCode.pipe(Effect.timeout("30 seconds"))).toBe(73);
        yield* worker(false);
        expect(yield* job.result.pipe(Effect.timeout("30 seconds"))).toEqual("3,2,1,0:fast:sam");
      }).pipe(Effect.provide(DBOS.Client.layer(application)), Effect.scoped);
      yield* stack.destroy();
    }),
  { timeout: 120_000, tags: ["provider:dbos", "provider:docker", "local"] },
);
