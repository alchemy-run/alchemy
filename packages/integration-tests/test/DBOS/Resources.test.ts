import * as DBOS from "@alchemy.run/dbos";
import * as Docker from "@alchemy.run/docker";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import { DBOSClient } from "@dbos-inc/dbos-sdk";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { postgres } from "./fixtures/host.ts";

const options = { providers: Layer.mergeAll(Docker.providers(), DBOS.providers()) };
const { test, beforeAll, afterAll } = Test.make(options);
const database = Core.scratchStack(options, "DBOSResources", import.meta.url);
const url = beforeAll(postgres(database), { timeout: 120_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(database.destroy(), { timeout: 120_000 });

describe("DBOS resources", { tags: ["provider:dbos", "local"] }, () => {
  test.provider(
    "provisions an empty database, repairs drift, preserves paused schedules and guards busy queues",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const application = { name: "orders", systemDatabaseUrl: yield* url };
        const client = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            DBOSClient.create({
              applicationName: application.name,
              systemDatabaseUrl: Redacted.value(application.systemDatabaseUrl),
            }),
          ),
          (client) => Effect.promise(() => client.destroy()),
        );
        const resources = (hour: number, workflowName = "Digest") =>
          Effect.gen(function* () {
            const queue = yield* DBOS.Queue("Orders", { application, globalConcurrency: hour });
            const schedule = yield* DBOS.Schedule("Daily", {
              application,
              name: "daily",
              workflowName,
              schedule: `0 ${hour} * * *`,
              cronTimezone: "America/Sao_Paulo",
              queueName: queue.queueName,
              context: { hour },
            });
            return { queueName: queue.queueName, scheduleId: schedule.scheduleId };
          });

        yield* stack.plan(resources(6));
        // A preview must not create the DBOS tables.
        const preview = yield* Effect.exit(Effect.tryPromise(() => client.listQueues()));
        expect(preview._tag).toBe("Failure");

        const first = yield* stack.deploy(resources(6));
        const queue = () => Effect.tryPromise(() => client.retrieveQueue(first.queueName));
        const schedule = () => Effect.tryPromise(() => client.getSchedule("daily"));
        expect((yield* queue())?.concurrency).toBe(6);
        expect((yield* schedule())?.queueName).toBe(first.queueName);
        yield* Effect.tryPromise(() => client.pauseSchedule("daily"));
        const updated = yield* stack.deploy(resources(7));
        expect(updated).toEqual(first);
        expect((yield* queue())?.concurrency).toBe(7);
        const edited = yield* schedule();
        expect(edited?.schedule).toBe("0 7 * * *");
        expect(edited?.context).toEqual({ hour: 7 });
        expect(edited?.status).toBe("PAUSED");
        const plan = yield* stack.plan(resources(7));
        expect(Object.values(plan.resources).filter((r) => r.action !== "noop")).toEqual([]);

        yield* Effect.tryPromise(() =>
          client.registerQueue(first.queueName, { globalConcurrency: 1 }),
        );
        yield* Effect.tryPromise(() => client.updateSchedule("daily", { schedule: "0 2 * * *" }));
        yield* stack.deploy(resources(7));
        expect((yield* queue())?.concurrency).toBe(7);
        expect((yield* schedule())?.schedule).toBe("0 7 * * *");

        const replacement = yield* stack.deploy(resources(7, "DailyReport"));
        expect(replacement.scheduleId).not.toBe(first.scheduleId);
        expect((yield* schedule())?.workflowName).toBe("DailyReport");

        const run = yield* Effect.tryPromise(() =>
          client.enqueue({
            queueName: first.queueName,
            workflowName: "DailyReport",
            workflowID: "pending",
          }),
        );
        const blocked = yield* Effect.exit(stack.destroy()).pipe(
          Effect.ensuring(Effect.promise(() => client.cancelWorkflow(run.workflowID))),
        );
        expect(blocked._tag).toBe("Failure");
        if (blocked._tag === "Failure")
          expect(Cause.pretty(blocked.cause)).toContain("Drain queue");
        expect((yield* queue())?.name).toBe(first.queueName);
        yield* stack.destroy();
        expect(yield* queue()).toBeNull();
        expect(yield* schedule()).toBeNull();
      }).pipe(Effect.scoped),
    { timeout: 120_000 },
  );

  test.provider(
    "routes a partitioned schedule and refuses to claim another application's queue",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const application = {
          name: "billing",
          systemDatabaseUrl: yield* url,
          systemDatabaseSchemaName: "accounting",
        };
        const client = yield* DBOS.makeClient(application);
        const deploy = (name: string) =>
          stack.deploy(
            Effect.gen(function* () {
              const queue = yield* DBOS.Queue("Invoices", {
                application,
                name,
                partitionConcurrency: 1,
                rateLimit: { limitPerPeriod: 10, periodSec: 30 },
              });
              const schedule = yield* DBOS.Schedule("DailyInvoices", {
                application,
                queueName: queue.queueName,
                queuePartitionKey: "west",
                workflowName: "Invoice",
                schedule: "0 8 * * *",
              });
              return { scheduleName: schedule.scheduleName };
            }),
          );

        const first = yield* deploy("invoices");
        const schedule = yield* Effect.tryPromise(() => client.getSchedule(first.scheduleName));
        expect(schedule?.queuePartitionKey).toBe("west");
        const queue = yield* Effect.tryPromise(() => client.retrieveQueue("invoices"));
        expect(queue?.partitionConcurrency).toBe(1);
        expect(queue?.rateLimit).toEqual({ limitPerPeriod: 10, periodSec: 30 });
        yield* deploy("billing");
        expect(yield* Effect.tryPromise(() => client.retrieveQueue("invoices"))).toBeNull();
        yield* stack.destroy();

        yield* Effect.tryPromise(() =>
          client.registerQueue("reserved", { applicationName: "other", globalConcurrency: 2 }),
        );
        const conflict = yield* Effect.exit(
          stack.plan(DBOS.Queue("Invoices", { application, name: "reserved" })),
        );
        expect(conflict._tag).toBe("Failure");
        if (conflict._tag === "Failure")
          expect(Cause.pretty(conflict.cause)).toContain("does not belong to application");
        yield* stack.destroy();
        const foreign = yield* Effect.tryPromise(() => client.retrieveQueue("reserved"));
        expect(foreign?.applicationName).toBe("other");
        yield* Effect.tryPromise(() => client.deleteQueue("reserved"));
      }).pipe(Effect.scoped),
    { timeout: 120_000 },
  );
});
