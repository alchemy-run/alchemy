import * as DBOS from "@alchemy.run/dbos";
import * as Docker from "@alchemy.run/docker";
import { describe, expect, it, layer } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import { DBOS as SDK } from "@dbos-inc/dbos-sdk";
import { makeCallback } from "alchemy/Callback";
import { Stack } from "alchemy/Stack";
import { type Namespace, ObjectHost } from "alchemy/Workers/ObjectHost";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { acquireRegistry, postgres } from "./fixtures/host.ts";

const counter = Effect.gen(function* () {
  const { storage, waitUntil, exclusive } = yield* DBOS.DurableObjectState;
  const read = storage.get<number>("count").pipe(Effect.map((n) => n ?? 0));
  const add = Effect.fn(function* (n: number) {
    const next = (yield* read) + n;
    yield* storage.put("count", next);
    return next;
  });
  const later = yield* makeCallback("add", add);
  const interrupted = yield* makeCallback("retry", () =>
    Effect.gen(function* () {
      if ((yield* add(1)) === 1) return yield* Effect.interrupt;
    }),
  );
  return {
    scheduleWithData: () =>
      storage.transaction(
        Effect.gen(function* () {
          yield* storage.put("cb:add:job", "user data");
          yield* later.schedule("job", { after: 0, payload: 1 });
          return [...(yield* storage.list())];
        }),
      ),
    scheduleInterrupted: () => interrupted.schedule("job", { after: 0, payload: null }),
    scheduleRetired: Effect.fn(function* () {
      // Register only for the scheduling call. The next activation has no handler.
      const retired = yield* makeCallback("retired", () => Effect.void);
      yield* retired.schedule("job", { after: 0, payload: null });
    }),
    save: () => storage.put({ "": null, "a\0b": new Map([["entry", 42n]]), ["__proto__"]: true }),
    load: Effect.fn(function* () {
      const value = yield* storage.get<Map<string, bigint>>("a\0b");
      return [yield* storage.get(""), String(value?.get("entry")), yield* storage.get("__proto__")];
    }),
    add,
    read: () => exclusive(exclusive(read)),
    fail: () => Effect.fail(new Error("counter failed")),
    delayedAdd: (by: number) => Effect.sleep("10 millis").pipe(Effect.andThen(add(by))),
    background: () => waitUntil(Effect.asVoid(add(1))),
    scheduleAndWait: () =>
      later
        .schedule("kept", { after: "2 seconds", payload: 3 })
        .pipe(Effect.andThen(Effect.sleep("3 seconds"))),
    schedule: Effect.fn(function* () {
      yield* Effect.all(
        [
          later.schedule("cancelled", { after: "1 second", payload: 100 }),
          later.schedule("kept", { after: "2 seconds", payload: 3 }),
        ],
        { concurrency: "unbounded" },
      );
      yield* later.cancel("cancelled");
    }),
    edit: Effect.fn(function* () {
      yield* storage.put({ "a/1": 1, "a/2": 2, "a/4": 4, b: 5 });
      return yield* storage.transaction(
        Effect.gen(function* () {
          const deleted = yield* storage.delete(["a/2", "a/2", "absent"]);
          yield* storage.put("a/3", 3);
          yield* storage
            .transaction(
              Effect.gen(function* () {
                yield* storage.delete("a/3");
                yield* storage.put("a/4", 40);
                return yield* Effect.fail("rollback");
              }),
            )
            .pipe(Effect.ignore);
          const page = yield* storage.list({
            prefix: "a/",
            startAfter: "a/1",
            end: "b",
            reverse: true,
            limit: 2,
          });
          return { deleted, page: [...page] };
        }),
      );
    }),
    rollback: () =>
      storage
        .transaction(
          Effect.gen(function* () {
            yield* storage.put("a/0", 0);
            yield* storage.delete("a/4");
            return yield* Effect.fail("rollback");
          }),
        )
        .pipe(Effect.ignore),
    entries: () => storage.list().pipe(Effect.map((values) => [...values])),
  };
});

class Counter extends DBOS.DurableObject<Counter>()("Counter", counter) {}

const plan = DBOS.layerObjectHost("Plan").pipe(
  Layer.provide(
    Layer.succeed(Stack, {
      name: "App",
      stage: "test",
      bindings: {},
      resources: {},
      actions: {},
    }),
  ),
);

it.effect(
  "can plan the same host twice without registering DBOS workflows",
  () =>
    Effect.gen(function* () {
      yield* Counter.pipe(Effect.provide(plan));
      yield* Counter.pipe(Effect.provide(plan));
    }),
  { tags: ["provider:dbos", "unit"] },
);

it.effect(
  "allows multiple consumers of a class but rejects a conflicting definition",
  () =>
    Effect.gen(function* () {
      class Conflict extends DBOS.DurableObject<Conflict>()("Counter", Effect.succeed({})) {}
      yield* Effect.all([Counter, Counter], { concurrency: 2 });
      const exit = yield* Effect.exit(Conflict);
      expect(exit._tag).toBe("Failure");
      if (exit._tag === "Failure")
        expect(Cause.pretty(exit.cause)).toContain("Duplicate object class 'Counter'");
    }).pipe(Effect.provide(plan)),
  { tags: ["provider:dbos", "unit"] },
);

class Counters extends Context.Service<
  Counters,
  { first: DBOS.DurableObjectNamespace<Counter>; second: Namespace }
>()("Counters") {}

const fresh = Effect.sync(() => crypto.randomUUID());
const options = { providers: Docker.providers() };
const { beforeAll, afterAll } = Test.make(options);
const stack = Core.scratchStack(options, "DBOSObjectHost", import.meta.url);
let url: Redacted.Redacted<string>;

const launch = Effect.gen(function* () {
  const applicationVersion = yield* fresh;
  yield* Effect.sync(() =>
    SDK.setConfig({
      name: "alchemy-test",
      applicationVersion,
      systemDatabaseUrl: Redacted.value(url),
      logLevel: "error",
    }),
  );
  yield* Effect.promise(() => SDK.launch());
});

const live = Layer.effect(
  Counters,
  Effect.gen(function* () {
    const host = yield* ObjectHost;
    const first = yield* Counter;
    const second: Namespace = yield* host.declare(
      "Second",
      Effect.map(counter, (methods) => ({
        ...methods,
        forward: (key: string) => first.getByName(key).add(2),
        recursive: (key: string) =>
          Effect.exit(second.getByName(key).read!()).pipe(Effect.map((exit) => exit._tag)),
      })),
    );
    yield* Effect.acquireRelease(launch, () =>
      Effect.promise(() => SDK.shutdown({ deregister: true })),
    );
    return { first, second };
  }),
).pipe(Layer.provide(DBOS.layerObjectHost("Counters")));

// DBOS owns the process-wide registry. The restart test needs the worker to itself.
describe.sequential(
  "DBOS Durable Objects",
  { tags: ["provider:dbos", "provider:docker", "local"] },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* acquireRegistry;
        url = yield* postgres(stack);
      }),
      { timeout: 180_000 },
    );
    afterAll.skipIf(!!process.env.NO_DESTROY)(stack.destroy(), { timeout: 120_000 });

    layer(live, { excludeTestServices: true })((it) => {
      it.effect(
        "serializes increments by class and key",
        () =>
          Effect.gen(function* () {
            const { first, second } = yield* Counters;
            const key = `a/${yield* fresh}`;
            const results: number[] = yield* Effect.all(
              Array.from({ length: 8 }, () => first.getByName(key).add(1)),
              { concurrency: "unbounded" },
            );
            expect(results.sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
            expect(yield* first.getByName(key + "/b").read()).toBe(0);
            expect(yield* second.getByName(key).read!()).toBe(0);
          }),
        30_000,
      );

      it.effect(
        "keeps object names with NUL distinct from their escaped spelling",
        () =>
          Effect.gen(function* () {
            const { first } = yield* Counters;
            const key = yield* fresh;
            expect(yield* first.getByName(key + "\0").add(1)).toBe(1);
            expect(yield* first.getByName(key + "\\u0000").read()).toBe(0);
          }),
        10_000,
      );

      it.effect(
        "isolates callback jobs from user data in the same transaction",
        () =>
          Effect.gen(function* () {
            const { first } = yield* Counters;
            const stub = first.getByName(yield* fresh);
            expect(yield* stub.scheduleWithData()).toEqual([["cb:add:job", "user data"]]);
            const count = yield* stub.read().pipe(
              Effect.repeat({
                while: (n) => n === 0,
                schedule: Schedule.spaced("100 millis"),
                times: 30,
              }),
            );
            expect(count).toBe(1);
            expect(yield* stub.entries()).toEqual([
              ["cb:add:job", "user data"],
              ["count", 1],
            ]);
          }),
        10_000,
      );

      it.effect(
        "redelivers a callback interrupted on its first attempt",
        () =>
          Effect.gen(function* () {
            const { first } = yield* Counters;
            const stub = first.getByName(yield* fresh);
            yield* stub.scheduleInterrupted();
            const attempts = yield* stub.read().pipe(
              Effect.repeat({
                while: (n) => n < 2,
                schedule: Schedule.spaced("100 millis"),
                times: 30,
              }),
            );
            expect(attempts).toBe(2);
          }),
        10_000,
      );

      it.effect(
        "stops waking for a job the current code has no handler for",
        () =>
          Effect.gen(function* () {
            const { first } = yield* Counters;
            const key = yield* fresh;
            yield* first.getByName(key).scheduleRetired();
            const runs = yield* Effect.promise(() =>
              SDK.listWorkflows({ objectID: `Counter/${key}` }),
            ).pipe(
              Effect.repeat({
                while: (rows) => rows.filter((row) => row.status === "SUCCESS").length < 2,
                schedule: Schedule.spaced("100 millis"),
                times: 30,
              }),
            );
            // Just the scheduling call and its wake, with no replacement enqueued.
            expect(runs.map((row) => row.status)).toEqual(["SUCCESS", "SUCCESS"]);
          }),
        10_000,
      );

      it.effect(
        "reports a failed workflow to the caller and keeps the partition available",
        () =>
          Effect.gen(function* () {
            const { first } = yield* Counters;
            const stub = first.getByName(yield* fresh);
            const error = yield* Effect.flip(stub.fail());
            expect(Cause.isUnknownError(error)).toBe(true);
            expect(yield* stub.add(1)).toBe(1);
          }),
        10_000,
      );

      it.effect(
        "allows cross-object calls and rejects a call back into the same partition",
        () =>
          Effect.gen(function* () {
            const { first, second } = yield* Counters;
            const key = yield* fresh;
            const stub = second.getByName(key);
            expect(yield* stub.forward!(key)).toBe(2);
            expect(yield* first.getByName(key).read()).toBe(2);
            expect(yield* stub.recursive!(key)).toBe("Failure");
          }),
        10_000,
      );

      it.effect(
        "round-trips structured values and arbitrary storage keys",
        () =>
          Effect.gen(function* () {
            const { first } = yield* Counters;
            const stub = first.getByName(yield* fresh);
            yield* stub.save();
            expect(yield* stub.load()).toEqual([null, "42", true]);
          }),
        10_000,
      );

      it.effect(
        "reuses the recorded result when the caller retries a workflow ID",
        () =>
          Effect.gen(function* () {
            const { first } = yield* Counters;
            const key = yield* fresh;
            const stub = first.getByName(key);
            const id = yield* fresh;
            const add = Effect.promise(() =>
              SDK.withNextWorkflowID(id, () => Effect.runPromise(stub.delayedAdd(2))),
            );
            expect(yield* add).toBe(2);
            yield* stub.background();
            expect(yield* add).toBe(2);
            expect(yield* stub.read()).toBe(3);
            const steps = yield* Effect.promise(() => SDK.listWorkflowSteps(id));
            expect(steps?.map((step) => step.name)).toEqual([
              "DBOS.sleep",
              "DBOS.objectState.get",
              "DBOS.objectState.set",
            ]);
            const status = yield* Effect.promise(() => SDK.getWorkflowStatus(id));
            expect(status).toMatchObject({
              objectName: "Counters",
              objectID: `Counter/${key}`,
              status: "SUCCESS",
            });
          }),
        30_000,
      );

      it.effect(
        "pages over pending changes and commits only successful transactions",
        () =>
          Effect.gen(function* () {
            const { first } = yield* Counters;
            const stub = first.getByName(yield* fresh);
            expect(yield* stub.edit()).toEqual({
              deleted: 1,
              page: [
                ["a/4", 4],
                ["a/3", 3],
              ],
            });
            yield* stub.rollback();
            expect(yield* stub.entries()).toEqual([
              ["a/1", 1],
              ["a/3", 3],
              ["a/4", 4],
              ["b", 5],
            ]);
          }),
        30_000,
      );

      it.effect(
        "keeps a scheduled callback when its caller times out before returning",
        () =>
          Effect.gen(function* () {
            const { first } = yield* Counters;
            const stub = first.getByName(yield* fresh);
            const call = yield* Effect.exit(
              Effect.tryPromise(() =>
                SDK.withWorkflowTimeout(1_500, () => Effect.runPromise(stub.scheduleAndWait())),
              ),
            );
            expect(call._tag).toBe("Failure");
            const count = yield* stub.read().pipe(
              Effect.repeat({
                while: (n) => n === 0,
                schedule: Schedule.spaced("200 millis"),
                times: 20,
              }),
            );
            expect(count).toBe(3);
          }),
        30_000,
      );

      it.effect(
        "runs pending callbacks on a new app version after the scheduling workflow expires",
        () =>
          Effect.gen(function* () {
            const { first } = yield* Counters;
            const stub = first.getByName(yield* fresh);
            yield* stub.add(4);
            yield* Effect.promise(() =>
              SDK.withWorkflowTimeout(1_500, () => Effect.runPromise(stub.schedule())),
            );
            yield* Effect.promise(() => SDK.shutdown());
            yield* launch;
            const count = yield* stub.read().pipe(
              Effect.repeat({
                while: (n) => n === 4,
                schedule: Schedule.spaced("200 millis"),
                times: 20,
              }),
            );
            expect(count).toBe(7);
          }),
        30_000,
      );
    });
  },
);
