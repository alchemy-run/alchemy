import {
  classifyMigrationHistory,
  diffMigrations,
  migrationsAttrs,
  rewrittenMigrationHistory,
  runMigrations,
  stampedOf,
} from "@alchemy.run/sql/Migrations";
import { hashMigrations } from "@alchemy.run/sql/SqlFile";
import { expect, layer } from "@alchemy.run/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";

const fixture = (name: string) => new URL(`./fixtures/${name}`, import.meta.url).pathname;

const describe = layer(NodeServices.layer);

describe("rewrittenMigrationHistory", (it) => {
  it.effect(
    "treats missing prior hashes as not rewritten",
    () =>
      Effect.sync(() => {
        expect(rewrittenMigrationHistory(undefined, { "0001.sql": "aaa" })).toBeUndefined();
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "treats additive files as not rewritten",
    () =>
      Effect.sync(() => {
        expect(
          rewrittenMigrationHistory(
            { "0001.sql": "aaa" },
            { "0001.sql": "aaa", "0002.sql": "bbb" },
          ),
        ).toBeUndefined();
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "detects a changed hash on an already-applied file",
    () =>
      Effect.sync(() => {
        expect(
          rewrittenMigrationHistory(
            { "0001.sql": "aaa", "0002.sql": "bbb" },
            { "0001.sql": "ccc", "0002.sql": "bbb" },
          ),
        ).toEqual({ changed: ["0001.sql"], removed: [] });
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "treats a file renamed with unchanged contents as not rewritten",
    () =>
      Effect.sync(() => {
        expect(
          rewrittenMigrationHistory(
            { "0001.sql": "aaa", "0002.sql": "bbb" },
            { "0002.sql": "bbb", "0003.sql": "aaa" },
          ),
        ).toBeUndefined();
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "detects a removed already-applied file",
    () =>
      Effect.sync(() => {
        expect(
          rewrittenMigrationHistory(
            { "0001.sql": "aaa", "0002.sql": "bbb" },
            { "0002.sql": "bbb" },
          ),
        ).toEqual({ changed: [], removed: ["0001.sql"] });
      }),
    { tags: ["unit", "local"] },
  );
});

const writeDir = (files: Record<string, string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({
      prefix: "alchemy-mig-hist-",
    });
    for (const [name, sql] of Object.entries(files)) {
      yield* fs.writeFileString(path.join(dir, name), sql);
    }
    return dir;
  });

describe("classifyMigrationHistory", (it) => {
  it.effect(
    "classifies a new file as pending",
    () =>
      Effect.gen(function* () {
        const dir = yield* writeDir({
          "0001_init.sql": "CREATE TABLE users (id int);",
          "0002_posts.sql": "CREATE TABLE posts (id int);",
        });
        const hashes = yield* hashMigrations(dir);
        const previous = { ...hashes };
        delete previous["0002_posts.sql"];
        const change = yield* classifyMigrationHistory({
          news: { migrations: dir },
          output: {
            migrationsTable: "__alchemy_migrations",
            migrationsHashes: previous,
          },
        });
        expect(change).toEqual({ kind: "pending" });
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "classifies an edited prior file as rewritten",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* writeDir({
          "0001_init.sql": "CREATE TABLE users (id int);",
        });
        const previous = yield* hashMigrations(dir);
        yield* fs.writeFileString(
          path.join(dir, "0001_init.sql"),
          "CREATE TABLE users (id int, name text);",
        );
        const change = yield* classifyMigrationHistory({
          news: { migrations: dir },
          output: {
            migrationsTable: "__alchemy_migrations",
            migrationsHashes: previous,
          },
        });
        expect(change.kind).toBe("rewritten");
        if (change.kind === "rewritten") {
          expect(change.changed).toEqual(["0001_init.sql"]);
          expect(change.removed).toEqual([]);
        }
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "classifies a deleted prior file as rewritten",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* writeDir({
          "0001_init.sql": "CREATE TABLE users (id int);",
          "0002_posts.sql": "CREATE TABLE posts (id int);",
        });
        const previous = yield* hashMigrations(dir);
        yield* fs.remove(path.join(dir, "0001_init.sql"));
        const change = yield* classifyMigrationHistory({
          news: { migrations: dir },
          output: {
            migrationsTable: "__alchemy_migrations",
            migrationsHashes: previous,
          },
        });
        expect(change.kind).toBe("rewritten");
        if (change.kind === "rewritten") {
          expect(change.changed).toEqual([]);
          expect(change.removed).toEqual(["0001_init.sql"]);
        }
      }),
    { tags: ["unit", "local"] },
  );
});

// A plan answers what a deploy would refuse before anything is applied: the
// directory's layout and records are local files, so `diff` reads them
// exactly as reconcile does.
describe("classifyMigrationHistory, layout", (it) => {
  const classify = (migrations: string | { dir: string }) =>
    classifyMigrationHistory({
      news: { migrations },
      output: { migrationsTable: "__alchemy_migrations", migrationsHashes: {} },
    });

  it.effect(
    "refuses a drizzle-kit 0.x layout",
    () =>
      Effect.gen(function* () {
        const result = yield* Effect.result(classify(fixture("drizzle-v0")));
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("DrizzleV0LayoutError");
        }
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "accepts what reconcile accepts",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const empty = yield* writeDir({});
        // Reconcile reads no records when there is no .sql file to apply.
        const journalOnly = yield* writeDir({});
        yield* fs.makeDirectory(path.join(journalOnly, "meta"));
        yield* fs.writeFileString(path.join(journalOnly, "meta", "_journal.json"), "{}");
        expect(yield* classifyMigrationHistory({ news: {}, output: undefined })).toEqual({
          kind: "none",
        });
        expect((yield* classify(empty)).kind).toBe("none");
        expect((yield* classify(journalOnly)).kind).toBe("none");
        expect((yield* classify(fixture("flat"))).kind).toBe("pending");
        expect((yield* classify(fixture("drizzle-v1"))).kind).toBe("pending");
        expect((yield* classify({ dir: fixture("prisma") })).kind).toBe("pending");
      }),
    { tags: ["unit", "local"] },
  );
});

describe("migrationsAttrs and stampedOf", (it) => {
  it.effect(
    "do not persist drizzle options",
    () =>
      Effect.sync(() => {
        const input = {
          dir: "./migrations",
          table: "custom_table",
          source: { tool: "drizzle", schema: "app_migrations", table: "custom_journal" } as const,
        };
        const run = {
          resolved: {
            dir: "./migrations",
            table: "custom_table",
            source: { tool: "drizzle", schema: "app_migrations", table: "custom_journal" } as const,
          },
          hashes: { "0001_init.sql": "hash-1" },
        };
        const attrs = migrationsAttrs({ input, run, output: undefined });
        expect(attrs).toEqual({
          migrationsDir: "./migrations",
          migrationsTable: "custom_table",
          migrationsHashes: { "0001_init.sql": "hash-1" },
        });
        expect("source" in attrs).toBe(false);
        const stamped = stampedOf(attrs);
        expect(stamped).toEqual({ table: "custom_table" });
        expect("source" in stamped).toBe(false);
        expect(stampedOf(undefined)).toEqual({ table: undefined });
      }),
    { tags: ["unit", "local"] },
  );
});

describe("drizzle option validation in plan and runMigrations", (it) => {
  const blanks = [
    { source: { tool: "drizzle", schema: "" } },
    { source: { tool: "drizzle", schema: "   " } },
    { source: { tool: "drizzle", table: "" } },
    { source: { tool: "drizzle", table: "  " } },
    { source: { schema: "" } },
    { source: { schema: "   " } },
    { source: { table: "" } },
    { source: { table: "  " } },
  ] as const;

  for (const blank of blanks) {
    it.effect(
      `classifyMigrationHistory rejects ${JSON.stringify(blank)}`,
      () =>
        Effect.gen(function* () {
          const empty = yield* writeDir({});
          for (const dir of [empty, fixture("drizzle-v1")]) {
            const result = yield* Effect.result(
              classifyMigrationHistory({
                news: { migrations: { dir, ...blank } },
                output: { migrationsTable: "__alchemy_migrations", migrationsHashes: {} },
              }),
            );
            expect(Result.isFailure(result)).toBe(true);
            if (Result.isFailure(result)) {
              expect(result.failure._tag).toBe("MigrationError");
            }
            const diff = yield* Effect.result(
              diffMigrations({
                news: { migrations: { dir, ...blank } },
                output: { migrationsTable: "__alchemy_migrations", migrationsHashes: {} },
              }),
            );
            expect(Result.isFailure(diff)).toBe(true);
            if (Result.isFailure(diff)) {
              expect(diff.failure._tag).toBe("MigrationError");
            }
          }
        }),
      { tags: ["unit", "local"] },
    );

    it.effect(
      `runMigrations rejects ${JSON.stringify(blank)} even with an empty directory`,
      () =>
        Effect.gen(function* () {
          const empty = yield* writeDir({});
          for (const dir of [empty, fixture("drizzle-v1")]) {
            let called = false;
            const result = yield* Effect.result(
              runMigrations({
                input: { dir, ...blank },
                stamped: {},
                withExecutor: () => {
                  called = true;
                  return Effect.void;
                },
              }),
            );
            expect(Result.isFailure(result)).toBe(true);
            if (Result.isFailure(result)) {
              expect(result.failure._tag).toBe("MigrationError");
            }
            expect(called).toBe(false);
          }
        }),
      { tags: ["unit", "local"] },
    );
  }

  it.effect(
    "classifies none and pending with valid drizzle options",
    () =>
      Effect.gen(function* () {
        const empty = yield* writeDir({});
        const options = {
          source: { tool: "drizzle", schema: "app_migrations", table: "custom_journal" } as const,
        };
        expect(
          yield* classifyMigrationHistory({
            news: { migrations: { dir: empty, ...options } },
            output: { migrationsTable: "__alchemy_migrations", migrationsHashes: {} },
          }),
        ).toEqual({ kind: "none" });
        expect(
          yield* classifyMigrationHistory({
            news: { migrations: { dir: fixture("drizzle-v1"), ...options } },
            output: { migrationsTable: "__alchemy_migrations", migrationsHashes: {} },
          }),
        ).toEqual({ kind: "pending" });
        const hashes = yield* hashMigrations(fixture("drizzle-v1"));
        expect(
          yield* classifyMigrationHistory({
            news: { migrations: { dir: fixture("drizzle-v1"), ...options } },
            output: { migrationsTable: "__alchemy_migrations", migrationsHashes: hashes },
          }),
        ).toEqual({ kind: "none" });
      }),
    { tags: ["unit", "local"] },
  );
});
