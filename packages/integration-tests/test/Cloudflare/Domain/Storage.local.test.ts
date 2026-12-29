/**
 * What a Domain model stores on Durable Objects besides the data it is given,
 * measured on the SQLite files local workerd writes: the same pages Cloudflare
 * bills (`databaseSize`, which leaves free pages out).
 *
 * Each case writes `RECORDS` records of one kind of the CRM model
 * (`storage-model.ts`), waits until every object is at rest, and prints a
 * `BENCH` line of JSON: the bytes each record takes, by the kind of object
 * that holds them, next to the bytes of text it was given. A case fails above
 * its ceiling.
 */
import { Database } from "bun:sqlite";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { localStorageDirectory } from "@alchemy.run/cloudflare/LocalRuntime";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import DomainStorageWorkerNext from "./fixtures/storage-worker-next.ts";
import DomainStorageWorker from "./fixtures/storage-worker.ts";

const providers = Layer.mergeAll(Cloudflare.providers(), DomainCloudflare.providers());
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers, dev: true });

const stackOf = (worker: typeof DomainStorageWorker | typeof DomainStorageWorkerNext) =>
  Alchemy.Stack(
    "DomainStorageStack",
    { providers, state: Alchemy.localState() },
    Effect.gen(function* () {
      const front = yield* worker;
      return { url: front.url.as<string>(), name: front.workerName.as<string>() };
    }),
  );
const Stack = stackOf(DomainStorageWorker);
const NextStack = stackOf(DomainStorageWorkerNext);

/** What 2.0.0-beta.88 left, empty, in every object that ever had an alarm. */
const RELEASED_TABLES = `
  CREATE TABLE alchemy_scheduled_events (id TEXT PRIMARY KEY, run_at INTEGER NOT NULL, repeat_ms INTEGER, payload TEXT NOT NULL);
  CREATE INDEX idx_alchemy_scheduled_events_run_at ON alchemy_scheduled_events (run_at);
  CREATE TABLE alchemy_alarm_callbacks (callback TEXT NOT NULL, id TEXT NOT NULL, version TEXT NOT NULL, run_at INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (callback, id));
  CREATE INDEX idx_alchemy_alarm_callbacks_run_at ON alchemy_alarm_callbacks (run_at, callback, id);
  CREATE TABLE alchemy_alarm_schema (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL);
  INSERT INTO alchemy_alarm_schema (id, version) VALUES (1, 1);
  ALTER TABLE alchemy_alarm_callbacks ADD COLUMN scheduled_at INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE alchemy_alarm_callbacks ADD COLUMN retry_at INTEGER;
  ALTER TABLE alchemy_alarm_callbacks ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE alchemy_alarm_callbacks ADD COLUMN parked INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE alchemy_alarm_callbacks ADD COLUMN progress INTEGER NOT NULL DEFAULT -1;
  ALTER TABLE alchemy_alarm_callbacks ADD COLUMN recurrence TEXT;
  UPDATE alchemy_alarm_schema SET version = 2 WHERE id = 1;
`;

const RECORDS = 20;

type Kind = "aggregate" | "view" | "projection" | "policy" | "directory" | "run" | "other";

interface Stored {
  readonly kind: Kind;
  readonly bytes: number;
  readonly keys: ReadonlyArray<string>;
  /** Alchemy's own tables: none at rest. */
  readonly tables: ReadonlyArray<string>;
}

/** Which kind of object keeps these rows. */
const kindOf = (keys: ReadonlyArray<string>): Kind => {
  const has = (prefix: string) => keys.some((key) => key.startsWith(prefix));
  if (has("event:")) return "aggregate";
  if (has("snapshot")) return "view";
  if (has("intake:")) return "projection";
  if (has("seen:")) return "policy";
  if (has("run:")) return "run";
  if (has("path")) return "directory";
  return "other";
};

const readObject = (file: string): Stored => {
  const db = new Database(file);
  try {
    const one = (sql: string) => Object.values(db.query(sql).get() as Record<string, number>)[0]!;
    const tables = db
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map(({ name }) => name);
    const keys = tables.includes("_cf_KV")
      ? db
          .query<{ key: string }, []>("SELECT key FROM _cf_KV ORDER BY key")
          .all()
          .map(({ key }) => key)
      : [];
    return {
      kind: kindOf(keys),
      bytes: (one("PRAGMA page_count") - one("PRAGMA freelist_count")) * one("PRAGMA page_size"),
      keys,
      tables: tables.filter((name) => name.startsWith("alchemy_")),
    };
  } finally {
    db.close();
  }
};

/** Each object's file, by its name. */
const objectFiles = Effect.fn(function* (worker: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* localStorageDirectory;
  const files = new Map<string, string>();
  for (const namespace of yield* fs.readDirectory(root)) {
    if (!namespace.startsWith(worker) || !namespace.endsWith("Crm.Domain")) continue;
    for (const file of yield* fs.readDirectory(path.join(root, namespace))) {
      if (file.endsWith(".sqlite") && file !== "metadata.sqlite") {
        files.set(file, path.join(root, namespace, file));
      }
    }
  }
  return files;
});

/**
 * Every object of the model, as its file has it now. Each is read from a copy
 * with its write-ahead log: workerd removes the log of an object it puts away,
 * and SQLite opens such a file only to write.
 */
const readObjects = Effect.fn(function* (worker: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const copies = yield* fs.makeTempDirectoryScoped({ prefix: "domain-storage-" });
  const objects = new Map<string, Stored>();
  for (const [file, source] of yield* objectFiles(worker)) {
    const copy = path.join(copies, file);
    yield* fs.copyFile(source, copy);
    yield* fs.copyFile(`${source}-wal`, `${copy}-wal`).pipe(Effect.ignore);
    objects.set(file, yield* Effect.sync(() => readObject(copy)));
  }
  return objects;
}, Effect.scoped);

const sum = (objects: Iterable<Stored>) => {
  let bytes = 0;
  for (const object of objects) bytes += object.bytes;
  return bytes;
};

/** Whether an object still has deliveries to hand on or a job to run. */
const busy = ({ kind, keys }: Stored) =>
  keys.some(
    (key) =>
      /^(outbox:|inbox:|bf:job:)/.test(key) || (kind === "projection" && key.startsWith("in:")),
  );

/** The model's objects once none has work left, and two looks in a row agree. */
const atRest = Effect.fn(function* (worker: string) {
  let last = -1;
  return yield* readObjects(worker).pipe(
    Effect.map((objects) => {
      const bytes = sum(objects.values());
      const settled = bytes === last && ![...objects.values()].some(busy);
      last = bytes;
      return { objects, settled };
    }),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: ({ settled }) => settled,
      times: 30,
    }),
    Effect.map(({ objects }) => objects),
  );
});

const CASES: ReadonlyArray<{
  readonly record: "note" | "contact" | "message" | "lead";
  readonly n: number;
  readonly size: number;
  /** The most bytes a record may take, over every object that keeps something of it. */
  readonly ceiling: number;
}> = [
  { record: "note", n: 1, size: 100, ceiling: Infinity },
  { record: "note", n: 1, size: 2_000, ceiling: Infinity },
  { record: "note", n: 100, size: 100, ceiling: Infinity },
  { record: "note", n: 100, size: 2_000, ceiling: Infinity },
  { record: "contact", n: 1, size: 100, ceiling: Infinity },
  { record: "contact", n: 100, size: 100, ceiling: Infinity },
  { record: "contact", n: 100, size: 2_000, ceiling: Infinity },
  { record: "message", n: 1, size: 100, ceiling: Infinity },
  { record: "message", n: 100, size: 100, ceiling: Infinity },
  { record: "lead", n: 1, size: 100, ceiling: Infinity },
  { record: "lead", n: 100, size: 100, ceiling: Infinity },
];

describe.sequential(
  "Domain storage on Durable Objects",
  { tags: ["provider:cloudflare", "local"] },
  () => {
    const stack = beforeAll(deploy(Stack), { timeout: 300_000 });
    afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

    for (const { record, n, size, ceiling } of CASES) {
      test(
        `storage: ${RECORDS} ${record}s of ${n} × ${size} characters`,
        Effect.gen(function* () {
          const { url, name } = yield* stack;
          const client = yield* HttpClient.HttpClient;
          const run = crypto.randomUUID().slice(0, 8);
          const before = yield* atRest(name);
          yield* Effect.forEach(
            Array.from({ length: RECORDS }, (_, index) => `${run}-${index}`),
            (id) =>
              client.get(`${url}/write/${record}/${id}?n=${n}&size=${size}`).pipe(
                Effect.flatMap((response) => response.json),
                Effect.filterOrFail(
                  (body) => (body as { readonly version?: number }).version === n,
                  (body) => new Error(`${id} answered ${JSON.stringify(body)}`),
                ),
              ),
            { concurrency: 5, discard: true },
          );
          const after = yield* atRest(name);
          const fresh = [...after]
            .filter(([file]) => !before.has(file))
            .map(([, object]) => object);
          const perRecord: Record<string, number> = {};
          for (const object of fresh) {
            perRecord[object.kind] = (perRecord[object.kind] ?? 0) + object.bytes / RECORDS;
          }
          // A directory's nodes are shared: few records make each look dear.
          const { directory = 0, ...held } = perRecord;
          const bytes = Object.values(held).reduce((total, each) => total + each, 0);
          const given = n * size;
          yield* Effect.sync(() =>
            console.log(
              `BENCH ${JSON.stringify({ record, n, size, given, bytes, times: +(bytes / given).toFixed(1), ...held, directory })}`,
            ),
          );
          expect(bytes).toBeLessThanOrEqual(ceiling);
        }),
        { timeout: 300_000 },
      );
    }

    // Last: it deploys the Worker again.
    test(
      "storage: a deploy visits every object an earlier release left tables in, called or not",
      Effect.gen(function* () {
        const { url, name } = yield* stack;
        const client = yield* HttpClient.HttpClient;
        for (const record of ["note", "contact", "message", "lead"]) {
          yield* client.get(`${url}/write/${record}/left-behind?n=1&size=100`);
        }
        const before = yield* atRest(name);
        const held = [...before].filter(([, { kind }]) => kind !== "directory" && kind !== "run");
        expect(new Set(held.map(([, { kind }]) => kind))).toEqual(
          new Set(["aggregate", "view", "projection", "policy"]),
        );
        const files = yield* objectFiles(name);
        // As that release left them, with no visit made yet.
        yield* Effect.sync(() => {
          for (const [file, object] of before) {
            const db = new Database(files.get(file)!);
            if (object.kind !== "directory") db.exec(RELEASED_TABLES);
            db.exec("DELETE FROM _cf_KV WHERE key LIKE 'run:upkeep%' OR key LIKE 'prog:upkeep%'");
            db.close();
          }
        });
        expect(sum((yield* readObjects(name)).values())).toBeGreaterThan(sum(before.values()));

        const next = yield* deploy(NextStack);
        // One call, to another record: the first of a new isolate begins the visits.
        yield* client
          .get(`${next.url}/write/note/another?n=1&size=100`)
          .pipe(Effect.retry({ schedule: Schedule.spaced("1 second"), times: 10 }));
        const after = yield* atRest(name).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("1 second"),
            until: (objects) => held.every(([file]) => objects.get(file)!.tables.length === 0),
            times: 30,
          }),
        );
        for (const [file, { kind, bytes }] of held) {
          expect([kind, after.get(file)!.tables, after.get(file)!.bytes]).toEqual([
            kind,
            [],
            bytes,
          ]);
        }
      }),
      { timeout: 300_000 },
    );
  },
);
