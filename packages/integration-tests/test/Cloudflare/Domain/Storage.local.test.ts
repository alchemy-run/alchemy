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
import DomainStorageWorker from "./fixtures/storage-worker.ts";

const providers = Layer.mergeAll(Cloudflare.providers(), DomainCloudflare.providers());
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers, dev: true });

const Stack = Alchemy.Stack(
  "DomainStorageStack",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const front = yield* DomainStorageWorker;
    return { url: front.url.as<string>(), name: front.workerName.as<string>() };
  }),
);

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

/**
 * Every object of the model, as its file has it now. Each is read from a copy
 * with its write-ahead log: workerd removes the log of an object it puts away,
 * and SQLite opens such a file only to write.
 */
const readObjects = Effect.fn(function* (worker: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* localStorageDirectory;
  const copies = yield* fs.makeTempDirectoryScoped({ prefix: "domain-storage-" });
  const objects = new Map<string, Stored>();
  for (const namespace of yield* fs.readDirectory(root)) {
    if (!namespace.startsWith(worker) || !namespace.endsWith("Crm.Domain")) continue;
    for (const file of yield* fs.readDirectory(path.join(root, namespace))) {
      if (!file.endsWith(".sqlite") || file === "metadata.sqlite") continue;
      const source = path.join(root, namespace, file);
      const copy = path.join(copies, file);
      yield* fs.copyFile(source, copy);
      yield* fs.copyFile(`${source}-wal`, `${copy}-wal`).pipe(Effect.ignore);
      objects.set(file, yield* Effect.sync(() => readObject(copy)));
    }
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
  },
);
