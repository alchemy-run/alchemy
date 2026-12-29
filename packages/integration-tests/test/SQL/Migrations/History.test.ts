import {
  classifyMigrationHistory,
  readMigrationRecords,
  rewrittenMigrationHistory,
} from "@alchemy.run/sql/Migrations";
import { hashMigrations, listSqlFiles } from "@alchemy.run/sql/SqlFile";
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

// One `<timestamp>_<name>/migration.sql` selects the directory layout, which
// runs nothing else: https://github.com/alchemy-run/alchemy/issues/4846
describe("mixed layouts", (it) => {
  const init = { "20260101000000_init/migration.sql": "CREATE TABLE users (id int);" };
  const mixed = {
    ...init,
    "0003_fix.sql": "CREATE TABLE fix (id int);",
    "0004_flag/migration.sql": "CREATE TABLE flag (id int);",
    "20260103000000_flat.sql": "CREATE TABLE flat (id int);",
    "20260104000000_up/up.sql": "CREATE TABLE up (id int);",
  };
  const writeTree = Effect.fn(function* (files: Record<string, string>) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-mixed-layout-" });
    for (const [name, sql] of Object.entries(files)) {
      const file = path.join(dir, name);
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      yield* fs.writeFileString(file, sql);
    }
    return dir;
  });
  const classify = (dir: string, migrationsHashes: Record<string, string>) =>
    classifyMigrationHistory({
      news: { migrations: dir },
      output: { migrationsTable: "__alchemy_migrations", migrationsHashes },
    });
  /** The hashes a deploy recorded for `files` before mixed layouts were refused. */
  const recordedBefore = Effect.fn(function* (files: Record<string, string>) {
    const listed = yield* listSqlFiles(yield* writeTree(files));
    return Object.fromEntries(listed.map((file) => [file.id, file.hash]));
  });

  it.effect(
    "refuses files the directory layout would skip, naming each",
    () =>
      Effect.gen(function* () {
        const dir = yield* writeTree(mixed);
        const recorded = yield* recordedBefore(mixed);
        for (const attempt of [
          Effect.asVoid(classify(dir, {})),
          Effect.asVoid(classify(dir, recorded)),
          Effect.asVoid(readMigrationRecords(dir)),
        ]) {
          const error = yield* Effect.flip(attempt);
          expect(error._tag).toBe("MigrationError");
          expect(error.message).toContain(
            "0003_fix.sql, 0004_flag/migration.sql, 20260103000000_flat.sql, 20260104000000_up/up.sql.",
          );
        }
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "a skipped file in prior state can be moved into the layout or removed",
    () =>
      Effect.gen(function* () {
        const recorded = yield* recordedBefore(mixed);
        const moved = yield* writeTree({
          ...init,
          "20260105000000_fix/migration.sql": mixed["0003_fix.sql"],
        });
        expect(yield* classify(moved, recorded)).toEqual({ kind: "pending" });
        expect(yield* classify(yield* writeTree(init), recorded)).toEqual({ kind: "none" });
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "a file beside migration.sql is neither run nor recorded",
    () =>
      Effect.gen(function* () {
        const files = { ...init, "20260101000000_init/down.sql": "DROP TABLE users;" };
        const dir = yield* writeTree(files);
        expect((yield* readMigrationRecords(dir)).map((r) => r.name)).toEqual([
          "20260101000000_init",
        ]);
        expect(Object.keys(yield* hashMigrations(dir))).toEqual([
          "20260101000000_init/migration.sql",
        ]);
        // State that did record it still plans no change, even once edited.
        const recorded = yield* recordedBefore({
          ...files,
          "20260101000000_init/down.sql": "DROP TABLE IF EXISTS users;",
        });
        expect(yield* classify(dir, recorded)).toEqual({ kind: "none" });
      }),
    { tags: ["unit", "local"] },
  );
});
