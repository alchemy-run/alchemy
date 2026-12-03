/**
 * `PiCluster.EntityStorage` on the storage an Effect Cluster entity has: rows of a
 * real Postgres in Docker that the suite deploys, through the cluster's own
 * `objectStorage`. Every case has an object of its own, so they run together.
 */
import * as Docker from "@alchemy.run/docker";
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
import { ObjectState, type ObjectStorage } from "alchemy/Workers/ObjectHost";
import { storageCallbacks } from "alchemy/Workers/StorageCallbacks";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { SqlClient } from "effect/sql/SqlClient";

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
const onDatabase = <A, E>(effect: Effect.Effect<A, E, SqlClient>) =>
  Effect.flatMap(Database, (database) => Effect.provide(effect, database));

const fresh = (name: string) => `Pi/${name}-${crypto.randomUUID().slice(0, 8)}`;

/** One entity id's storage, as the cluster's object host gives it to an instance. */
const storageOf = (object: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient;
    return objectStorage(sql, object, yield* makeInputGate);
  });

/** What `PiCluster.EntityStorage` gives a harness yielded in an entity with `storage`. */
const instanceIn = (storage: ObjectStorage) =>
  Effect.gen(function* () {
    return yield* (yield* Pi.Storage).instance;
  }).pipe(
    Effect.provide(PiCluster.EntityStorage),
    Effect.provideService(ObjectState, {
      storage,
      exclusive: (effect) => effect,
      waitUntil: (effect) => Effect.asVoid(Effect.forkDetach(effect)),
    }),
    // The callbacks every object host gives an instance, on the same rows.
    Effect.provide(
      storageCallbacks(storage, {
        set: (at) => storage.put("~alarm", at),
        get: Effect.map(storage.get<number>("~alarm"), (at) => at ?? null),
      }).callbacks,
    ),
  );

/** Pi's storage of the object `object`, opened as an instance that starts opens it. */
const open = (object: string) =>
  Effect.gen(function* () {
    const instance = yield* instanceIn(yield* storageOf(object));
    return yield* instance.open("pi_");
  });

/** Pi's cases are Promises: each gets a database connection for as long as it runs. */
const withDatabase = <A>(
  use: (run: <B>(effect: Effect.Effect<B, unknown, SqlClient>) => Promise<B>) => Promise<A>,
) =>
  Effect.runPromise(
    onDatabase(
      Effect.gen(function* () {
        const context = yield* Effect.context<SqlClient>();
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
    yield* onDatabase(Effect.flatMap(SqlClient, (sql) => sql`SELECT 1`)).pipe(
      Effect.retry({ schedule: Schedule.spaced("1 second"), times: 60 }),
    );
    yield* onDatabase(Effect.flatMap(SqlClient, (sql) => migrate(sql)));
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
        const first = yield* instanceIn(yield* storageOf(object));
        const again = yield* instanceIn(yield* storageOf(object));
        expect(first.id).toBeTruthy();
        expect(again.id).toBe(first.id);
        const other = yield* instanceIn(yield* storageOf(fresh("id")));
        expect(other.id).not.toBe(first.id);
      }),
    ),
  );

  test(
    "the harness wakes the object through the callbacks its host gives it",
    onDatabase(
      Effect.gen(function* () {
        const instance = yield* instanceIn(yield* storageOf(fresh("callbacks")));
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
        const first = yield* instanceIn(yield* storageOf(object));
        yield* first.values!.put("who", "alice");
        const again = yield* instanceIn(yield* storageOf(object));
        expect(yield* again.values!.get("who")).toBe("alice");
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
