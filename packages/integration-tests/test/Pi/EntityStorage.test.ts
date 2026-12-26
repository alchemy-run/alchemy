/**
 * `PiCluster.EntityStorage` on what an Effect Cluster entity has on a pool
 * without objects of its own: its rows in a real Postgres in Docker that the
 * suite deploys, through the cluster's own `objectStorage`, and Pi's tables
 * beside them. Every case has an object of its own, so they run together.
 */
import * as Docker from "@alchemy.run/docker";
import { InstanceDatabase } from "@alchemy.run/effect-cluster/Host";
import { migrate, objectStorage } from "@alchemy.run/effect-cluster/ObjectHost";
import * as Pi from "@alchemy.run/pi";
import * as PiCluster from "@alchemy.run/pi/EffectCluster";
import { describe, expect, it } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ROOT_CONVERSATION_ID, type Storage as PiStorage } from "@earendil-works/pi-durable";
import { commitWrites, registerStorageConformance } from "@earendil-works/pi-durable/testing";
import { PgClient } from "@effect/sql-pg";
import { makeInputGate } from "alchemy/Workers/InputGate";
import { ObjectState } from "alchemy/Workers/ObjectHost";
import { storageCallbacks } from "alchemy/Workers/StorageCallbacks";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { rows, UPGRADED, upgraded } from "./fixtures/upgrade.ts";

const testOptions = { providers: Docker.providers() };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const stack = Core.scratchStack(testOptions, "PiEntityStorage", import.meta.url);

const tags = ["provider:pi", "provider:cluster", "provider:docker", "local"];
const PASSWORD = "pi-object-storage";

// The port is one Docker picks, read from the deploy.
let url = "";
const Database = Effect.suspend(() =>
  Effect.succeed(PgClient.layer({ url: Redacted.make(url), maxConnections: 2 })),
);

/** Run `effect` on the database the suite deployed. */
const onDatabase = <A, E>(effect: Effect.Effect<A, E, PgClient.PgClient>) =>
  Effect.flatMap(Database, (database) => Effect.provide(effect, database));

const fresh = (name: string) => `Pi/${name}-${crypto.randomUUID().slice(0, 8)}`;

/** One entity id's storage, as the cluster's object host gives it to an instance. */
const storageOf = (object: string) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    return objectStorage(sql, object, yield* makeInputGate);
  });

/** What `PiCluster.EntityStorage` gives a harness yielded in the entity `object`, as the host runs it. */
const instanceIn = (object: string) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    const storage = yield* storageOf(object);
    return yield* Effect.gen(function* () {
      return yield* (yield* Pi.Storage).instance;
    }).pipe(
      Effect.provide(PiCluster.EntityStorage),
      Effect.provideService(ObjectState, {
        storage,
        exclusive: (effect) => effect,
        waitUntil: (effect) => Effect.asVoid(Effect.forkDetach(effect)),
      }),
      Effect.provideService(InstanceDatabase, { kind: "postgres", sql, object }),
      // The callbacks every object host gives an instance, on the same rows.
      Effect.provide(
        storageCallbacks(storage, {
          set: (at) => storage.put("~alarm", at),
          get: Effect.map(storage.get<number>("~alarm"), (at) => at ?? null),
        }).callbacks,
      ),
    );
  });

/** Pi's storage of the object `object`, opened as an instance that starts opens it. */
const open = (object: string) =>
  Effect.gen(function* () {
    const instance = yield* instanceIn(object);
    return yield* instance.open("pi_");
  });

/** Pi's cases are Promises: each gets a database connection for as long as it runs. */
const withDatabase = <A>(
  use: (run: <B>(effect: Effect.Effect<B, unknown, PgClient.PgClient>) => Promise<B>) => Promise<A>,
) =>
  Effect.runPromise(
    onDatabase(
      Effect.gen(function* () {
        const context = yield* Effect.context<PgClient.PgClient>();
        return yield* Effect.promise(() =>
          use((effect) => Effect.runPromise(Effect.provideContext(effect, context))),
        );
      }),
    ),
  );

beforeAll(
  Effect.gen(function* () {
    if (!process.env.NO_DESTROY) yield* stack.destroy();
    const database = yield* stack.deploy(
      Docker.Container("Postgres", {
        image: "postgres:17-alpine",
        environment: { POSTGRES_PASSWORD: PASSWORD },
        ports: [{ external: 0, internal: 5432 }],
        start: true,
      }),
    );
    url = `postgres://postgres:${PASSWORD}@127.0.0.1:${database.ports["5432/tcp"]}/postgres`;
    // The image restarts the server once while it initializes the database.
    yield* onDatabase(Effect.flatMap(PgClient.PgClient, (sql) => sql`SELECT 1`)).pipe(
      Effect.retry({ schedule: Schedule.spaced("1 second"), times: 60 }),
    );
    yield* onDatabase(Effect.flatMap(PgClient.PgClient, (sql) => migrate(sql)));
  }),
  { timeout: 180_000 },
);

afterAll.skipIf(!!process.env.NO_DESTROY)(stack.destroy(), { timeout: 120_000 });

registerStorageConformance(
  { describe: (name, suite) => describe(name, { tags }, suite), expect, it },
  "PiCluster.EntityStorage",
  (use) =>
    withDatabase(async (run) => {
      await use(await run(open(fresh("conformance"))));
    }),
);

/**
 * The same cases, each read answered by a storage opened again on the
 * object's rows: what a commit stored is all an object that starts again
 * has, and it must answer as the storage that made it.
 */
registerStorageConformance(
  { describe: (name, suite) => describe(name, { tags }, suite), expect, it },
  "PiCluster.EntityStorage, opened again for every read",
  (use) =>
    withDatabase(async (run) => {
      const object = fresh("reopened");
      const writer = await run(open(object));
      // Once the writer is closed, it answers every call: with a refusal.
      let closed = false;
      const reopened = new Proxy(writer, {
        get: (target, property, receiver) => {
          const method = Reflect.get(target, property, receiver);
          if (typeof method !== "function") return method;
          if (closed || property === "commit" || property === "mintId" || property === "close") {
            if (property === "close") closed = true;
            return (method as (...args: never[]) => unknown).bind(target);
          }
          return async (...args: never[]) => {
            const again = await run(open(object));
            return (Reflect.get(again, property) as (...args: never[]) => unknown).apply(
              again,
              args,
            );
          };
        },
      }) as PiStorage;
      await use(reopened);
    }),
);

describe("PiCluster.EntityStorage", { tags }, () => {
  test(
    "an object keeps the id its sandboxes are keyed on",
    onDatabase(
      Effect.gen(function* () {
        const object = fresh("id");
        const first = yield* instanceIn(object);
        const again = yield* instanceIn(object);
        expect(first.id).toBeTruthy();
        expect(again.id).toBe(first.id);
        const other = yield* instanceIn(fresh("id"));
        expect(other.id).not.toBe(first.id);
      }),
    ),
  );

  test(
    "the harness wakes the object through the callbacks its host gives it",
    onDatabase(
      Effect.gen(function* () {
        const instance = yield* instanceIn(fresh("callbacks"));
        expect(instance.evictable).toBe(true);
        expect(instance.callbacks).toBeDefined();
      }),
    ),
  );

  test(
    "the harness's values are kept in the object's rows",
    onDatabase(
      Effect.gen(function* () {
        const object = fresh("values");
        const first = yield* instanceIn(object);
        yield* first.values!.put("who", "alice");
        const again = yield* instanceIn(object);
        expect(yield* again.values!.get("who")).toBe("alice");
      }),
    ),
  );

  test(
    "a record updated in place is kept once, and read as it is now",
    onDatabase(
      Effect.gen(function* () {
        const object = fresh("in-place");
        const storage = yield* open(object);
        const commit = (writes: Parameters<typeof commitWrites>[1]) =>
          Effect.promise(() => commitWrites(storage, writes, BACKGROUND_CONTEXT));
        yield* commit([{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }]);
        const taskId = yield* Effect.promise(() => storage.mintId<never>());
        const task = (phase: number) => ({
          id: taskId,
          conversationId: ROOT_CONVERSATION_ID,
          kind: "test.task",
          version: 1,
          input: { value: taskId },
          state: { status: "pending" as const, checkpoint: { phase } },
          background: false,
          abortRequested: false,
        });
        for (let phase = 0; phase < 20; phase++) {
          yield* commit([{ type: "task", value: task(phase) as never }]);
        }
        const sql = yield* PgClient.PgClient;
        const rows = yield* sql<{
          count: string;
        }>`SELECT count(*) AS count FROM pi_tasks WHERE object = ${object}`;
        expect(Number(rows[0]!.count)).toBe(1);
        // An object that starts again reads the task as it is now.
        const again = yield* open(object);
        const read = yield* Effect.promise(() => again.task(taskId, BACKGROUND_CONTEXT));
        expect(read).toEqual(task(19));
      }),
    ),
  );

  test(
    "an object whose rows Pi 1.5.0 wrote keeps its conversations and finishes its runs",
    onDatabase(
      Effect.gen(function* () {
        const object = fresh("upgrade");
        const instance = yield* instanceIn(object);
        yield* instance.open("pi_");
        const sql = yield* PgClient.PgClient;
        // The same rows as in SQLite, less its schema version: Postgres keeps none.
        for (const { table, columns, values } of rows) {
          if (table === "pi_durable_schema") continue;
          if (table === "pi_durable_metadata") {
            const [nextId, nextSeq] = ["next_id", "next_seq"].map((name) =>
              Number(values[columns.indexOf(name)]),
            );
            yield* sql`UPDATE pi_metadata SET next_id = ${nextId!}, next_seq = ${nextSeq!} WHERE object = ${object}`;
            continue;
          }
          yield* sql.unsafe(
            `INSERT INTO ${table} (object, ${columns.join(", ")}) VALUES ($1, ${columns.map((_, index) => `$${index + 2}`).join(", ")})`,
            [object, ...values],
          );
        }
        const report = yield* upgraded(
          Layer.succeed(Pi.Storage, {
            instance: instanceIn(object).pipe(Effect.provideService(PgClient.PgClient, sql)),
          }),
        );
        expect(report).toMatchObject(UPGRADED);
      }),
    ),
    { timeout: 60_000 },
  );

  test(
    "removing a conversation removes its rows, and leaves the object's others",
    onDatabase(
      Effect.gen(function* () {
        const object = fresh("remove");
        const instance = yield* instanceIn(object);
        const storage = yield* instance.open("pi_");
        const commit = (writes: Parameters<typeof commitWrites>[1]) =>
          Effect.promise(() => commitWrites(storage, writes, BACKGROUND_CONTEXT));
        const other = yield* Effect.promise(() => storage.mintId<never>());
        yield* commit([
          { type: "conversation", value: { id: ROOT_CONVERSATION_ID } },
          { type: "conversation", value: { id: other } },
        ]);
        const entry = yield* Effect.promise(() => storage.mintId<never>());
        yield* commit([
          { type: "entry", value: { id: entry, conversationId: other, kind: "message" } as never },
        ]);
        yield* instance.remove(other);
        const sql = yield* PgClient.PgClient;
        const left = yield* sql<{ conversations: string; entries: string }>`SELECT
          (SELECT count(*) FROM pi_conversations WHERE object = ${object}) AS conversations,
          (SELECT count(*) FROM pi_entries WHERE object = ${object}) AS entries`;
        expect(Number(left[0]!.conversations)).toBe(1);
        expect(Number(left[0]!.entries)).toBe(0);
        const again = yield* open(object);
        expect(yield* Effect.promise(() => again.conversation(other, BACKGROUND_CONTEXT))).toBe(
          undefined,
        );
        expect(
          (yield* Effect.promise(() =>
            again.conversation(ROOT_CONVERSATION_ID, BACKGROUND_CONTEXT),
          ))?.id,
        ).toBe(ROOT_CONVERSATION_ID);
      }),
    ),
  );

  test(
    "a second owner of an object's storage is refused, and overwrites nothing",
    onDatabase(
      Effect.gen(function* () {
        const object = fresh("owners");
        // Two runners that both hold the object: each opened it before the other wrote.
        const first = yield* open(object);
        const second = yield* open(object);
        const commit = (storage: PiStorage) =>
          Effect.result(
            Effect.tryPromise(() =>
              commitWrites(
                storage,
                [{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }],
                BACKGROUND_CONTEXT,
              ),
            ),
          );
        expect((yield* commit(first))._tag).toBe("Success");
        const refused = yield* commit(second);
        expect(refused._tag).toBe("Failure");
        // What the first one stored is what an object that starts again reads.
        const again = yield* open(object);
        const conversation = yield* Effect.promise(() =>
          again.conversation(ROOT_CONVERSATION_ID, BACKGROUND_CONTEXT),
        );
        expect(conversation?.id).toBe(ROOT_CONVERSATION_ID);
      }),
    ),
  );

  test(
    "it can't be opened outside an entity",
    Effect.gen(function* () {
      const instance = yield* Effect.gen(function* () {
        return yield* (yield* Pi.Storage).instance;
      }).pipe(Effect.provide(PiCluster.EntityStorage));
      expect(instance.id).toBe("");
      const opened = yield* Effect.result(instance.open("pi_"));
      expect(opened._tag).toBe("Failure");
    }),
  );
});
