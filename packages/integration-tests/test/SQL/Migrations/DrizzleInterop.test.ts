import { Database } from "bun:sqlite";
import {
  applyMigrations,
  MigrationError,
  readDrizzleDirRecords,
  type SqlExecutor,
} from "@alchemy.run/sql/Migrations";
import { expect, layer } from "@alchemy.run/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate as drizzleMigrate } from "drizzle-orm/bun-sqlite/migrator";
import { drizzle as pgDrizzle } from "drizzle-orm/pglite";
import { migrate as pgDrizzleMigrate } from "drizzle-orm/pglite/migrator";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import { makeSqliteExecutor, tableNames } from "./sqlite-executor.ts";

/**
 * Adopting a drizzle-kit-migrated database (the Seth case): the user ran
 * `drizzle-kit generate` + `drizzle-kit migrate` before Alchemy ever saw
 * the database. Migrating to Alchemy is a ONE-WAY conversion — drizzle's
 * REAL migrator (bun-sqlite driver) produces the starting state, our flow
 * copies its history into `__alchemy_migrations` and owns bookkeeping from
 * then on; `__drizzle_migrations` is frozen, never written or dropped.
 */

const fixturesDir = new URL("./fixtures/drizzle-v1", import.meta.url).pathname;

const describe = layer(NodeServices.layer);

const rowsOf = (db: Database, table: string) =>
  db.query(`SELECT hash, name FROM ${table} ORDER BY id;`).all() as Array<{
    hash: string;
    name: string;
  }>;

describe("drizzle adoption (one-way conversion)", (it) => {
  it.effect(
    "converts drizzle-kit history into __alchemy_migrations without replaying",
    () =>
      Effect.gen(function* () {
        const db = new Database(":memory:");
        // The user's pre-Alchemy state, produced by drizzle's own migrator.
        yield* Effect.sync(() =>
          drizzleMigrate(drizzle({ client: db }), { migrationsFolder: fixturesDir }),
        );
        const drizzleRows = rowsOf(db, "__drizzle_migrations");
        expect(drizzleRows.length).toBe(2);

        // First Alchemy deploy: adopt. A replay would throw on the bare
        // CREATE TABLEs, so passing proves conversion-not-reapplication.
        const executor = makeSqliteExecutor(db);
        yield* applyMigrations({
          resolved: { dir: fixturesDir, table: "__alchemy_migrations" },
          executor,
        });

        const ours = rowsOf(db, "__alchemy_migrations");
        expect(ours.map((r) => r.name)).toEqual([
          "20240101000000_init",
          "20240102000000_add_posts",
        ]);
        // drizzle's hashes are sha256 of migration.sql — carried verbatim.
        expect(ours.map((r) => r.hash)).toEqual(drizzleRows.map((r) => r.hash));
        // The drizzle table is frozen, not dropped.
        expect(rowsOf(db, "__drizzle_migrations")).toEqual(drizzleRows);
        expect(tableNames(db)).toEqual(
          expect.arrayContaining(["users", "posts", "__drizzle_migrations"]),
        );
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "after conversion, drizzle's table is never written again",
    () =>
      Effect.gen(function* () {
        const db = new Database(":memory:");
        yield* Effect.sync(() =>
          drizzleMigrate(drizzle({ client: db }), { migrationsFolder: fixturesDir }),
        );
        const frozen = rowsOf(db, "__drizzle_migrations");

        const executor = makeSqliteExecutor(db);
        yield* applyMigrations({
          resolved: { dir: fixturesDir, table: "__alchemy_migrations" },
          executor,
        });
        yield* applyMigrations({
          resolved: { dir: fixturesDir, table: "__alchemy_migrations" },
          executor,
        });

        // One-way: drizzle's table never moves again.
        expect(rowsOf(db, "__drizzle_migrations")).toEqual(frozen);
        expect(rowsOf(db, "__alchemy_migrations").length).toBe(2);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "names drizzle-orm 0.x history the way drizzle-orm 1.0's own upgrade names it",
    () =>
      Effect.gen(function* () {
        // What drizzle-orm 1.0 records for the fixture, cut back to the columns
        // drizzle-orm 0.x kept: `id`, `hash`, `created_at` (milliseconds).
        const reference = new Database(":memory:");
        yield* Effect.sync(() =>
          drizzleMigrate(drizzle({ client: reference }), { migrationsFolder: fixturesDir }),
        );
        const recorded = reference
          .query("SELECT hash, created_at FROM __drizzle_migrations ORDER BY id;")
          .all() as Array<{ hash: string; created_at: number }>;
        const migratedByDrizzleV0 = () => {
          const db = new Database(":memory:");
          db.run(
            "CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, hash text NOT NULL, created_at numeric);",
          );
          db.run("INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?);", [
            recorded[0].hash,
            // 0.x stored the journal's `when`, which carries milliseconds.
            Number(recorded[0].created_at) + 417,
          ]);
          db.run("CREATE TABLE users (id integer PRIMARY KEY NOT NULL, name text NOT NULL);");
          db.run("CREATE UNIQUE INDEX users_name_unique ON users (name);");
          return db;
        };

        // drizzle-orm 1.0 upgrades the table in place and applies the rest.
        const theirs = migratedByDrizzleV0();
        yield* Effect.sync(() =>
          drizzleMigrate(drizzle({ client: theirs }), { migrationsFolder: fixturesDir }),
        );

        const ours = migratedByDrizzleV0();
        yield* applyMigrations({
          resolved: { dir: fixturesDir, table: "__alchemy_migrations" },
          executor: makeSqliteExecutor(ours),
        });

        expect(rowsOf(ours, "__alchemy_migrations")).toEqual(
          rowsOf(theirs, "__drizzle_migrations"),
        );
        expect(rowsOf(ours, "__alchemy_migrations").map((r) => r.name)).toEqual([
          "20240101000000_init",
          "20240102000000_add_posts",
        ]);
        // The 0.x table is frozen as drizzle-orm 0.x left it.
        expect(
          ours.query("SELECT name FROM pragma_table_info('__drizzle_migrations');").all(),
        ).toEqual([{ name: "id" }, { name: "hash" }, { name: "created_at" }]);
        expect(tableNames(ours)).toContain("posts");
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "our flow is idempotent across repeated deploys",
    () =>
      Effect.gen(function* () {
        const db = new Database(":memory:");
        const executor = makeSqliteExecutor(db);
        yield* applyMigrations({
          resolved: { dir: fixturesDir, table: "__alchemy_migrations" },
          executor,
        });
        const first = rowsOf(db, "__alchemy_migrations");
        yield* applyMigrations({
          resolved: { dir: fixturesDir, table: "__alchemy_migrations" },
          executor,
        });
        expect(rowsOf(db, "__alchemy_migrations")).toEqual(first);
        // No drizzle table was ever created on a greenfield database.
        expect(tableNames(db)).not.toContain("__drizzle_migrations");
      }),
    { tags: ["unit", "local"] },
  );
});

type PgHistoryRow = {
  hash: string;
  created_at: number | null;
  name: string | null;
  applied_at: Date | null;
};

const makePgDatabase = Effect.gen(function* () {
  const db = yield* Effect.acquireRelease(
    Effect.sync(() => new PGlite()),
    (db) => Effect.promise(() => db.close()),
  );
  const query = <T>(sql: string, params: ReadonlyArray<unknown> = []) =>
    Effect.tryPromise({
      try: async () => (await db.query<T>(sql, [...params])).rows,
      catch: (cause) => new MigrationError({ message: String(cause), cause }),
    });
  const executor: SqlExecutor = {
    dialect: "postgres",
    query: (sql, params) => query<Record<string, unknown>>(sql, params),
    batch: (statements) =>
      Effect.tryPromise({
        try: async () => {
          await db.transaction(async (tx) => {
            for (const statement of statements) await tx.exec(statement);
          });
        },
        catch: (cause) => new MigrationError({ message: String(cause), cause }),
      }),
  };
  const history = (schema: "drizzle" | "public") =>
    query<PgHistoryRow>(
      `SELECT hash, created_at, name, applied_at FROM ${schema}.__drizzle_migrations ORDER BY id;`,
    );
  const drizzleSchemas = () =>
    query<{ nspname: string }>("SELECT nspname FROM pg_namespace WHERE nspname = 'drizzle';");
  const migrateWithDrizzle = (migrationsSchema?: string) =>
    Effect.promise(() =>
      pgDrizzleMigrate(pgDrizzle({ client: db }), {
        migrationsFolder: fixturesDir,
        ...(migrationsSchema === undefined ? {} : { migrationsSchema }),
      }),
    );
  const apply = (dir = fixturesDir) =>
    applyMigrations({ resolved: { dir, table: "__drizzle_migrations" }, executor });
  return { query, executor, history, drizzleSchemas, migrateWithDrizzle, apply };
});

const initialNames = ["20240101000000_init", "20240102000000_add_posts"];

describe("postgres drizzle adoption with table __drizzle_migrations", (it) => {
  it.effect(
    "copies drizzle v1 history from the drizzle schema without replaying",
    () =>
      Effect.gen(function* () {
        const pg = yield* makePgDatabase;
        yield* pg.migrateWithDrizzle();
        const frozen = yield* pg.query("SELECT * FROM drizzle.__drizzle_migrations ORDER BY id;");
        const drizzleRows = yield* pg.history("drizzle");
        expect(drizzleRows.map((r) => r.name)).toEqual(initialNames);
        yield* pg.query("INSERT INTO users (id, name) VALUES (1, 'existing');");

        yield* pg.apply();

        const adopted = yield* pg.query("SELECT * FROM public.__drizzle_migrations ORDER BY id;");
        expect(yield* pg.history("public")).toEqual(drizzleRows);
        expect(yield* pg.query("SELECT * FROM drizzle.__drizzle_migrations ORDER BY id;")).toEqual(
          frozen,
        );

        // A second deploy changes nothing.
        yield* pg.apply();
        expect(yield* pg.query("SELECT * FROM public.__drizzle_migrations ORDER BY id;")).toEqual(
          adopted,
        );

        // A new migration is the only one applied afterwards.
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-mig-pg-" });
        yield* fs.copy(fixturesDir, dir);
        const next = "20240103000000_add_comments";
        yield* fs.makeDirectory(path.join(dir, next));
        yield* fs.writeFileString(
          path.join(dir, next, "migration.sql"),
          "CREATE TABLE comments (id integer PRIMARY KEY NOT NULL, body text NOT NULL);",
        );
        yield* pg.apply(dir);
        yield* pg.apply(dir);

        const after = yield* pg.query("SELECT * FROM public.__drizzle_migrations ORDER BY id;");
        expect(after.length).toBe(3);
        expect(after.slice(0, 2)).toEqual(adopted);
        const records = yield* readDrizzleDirRecords(dir);
        const added = (yield* pg.history("public"))[2];
        expect(added).toEqual({
          hash: records[2].hash,
          created_at: records[2].createdAtMillis,
          name: next,
          applied_at: expect.anything(),
        });
        expect(added.applied_at).not.toBeNull();
        expect(yield* pg.query("SELECT to_regclass('public.comments')::text AS name;")).toEqual([
          { name: "comments" },
        ]);
        expect(yield* pg.query("SELECT * FROM users;")).toEqual([{ id: 1, name: "existing" }]);
        expect(yield* pg.query("SELECT * FROM drizzle.__drizzle_migrations ORDER BY id;")).toEqual(
          frozen,
        );
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "copies drizzle-orm 0.x history from the drizzle schema and reconstructs names",
    () =>
      Effect.gen(function* () {
        const pg = yield* makePgDatabase;
        yield* pg.migrateWithDrizzle();
        const recorded = yield* pg.history("drizzle");
        // Reduce the history to the columns drizzle-orm 0.x kept.
        yield* pg.executor.batch([
          "ALTER TABLE drizzle.__drizzle_migrations DROP COLUMN name, DROP COLUMN applied_at;",
          "UPDATE drizzle.__drizzle_migrations SET created_at = created_at + 417;",
        ]);
        const frozen = yield* pg.query("SELECT * FROM drizzle.__drizzle_migrations ORDER BY id;");
        expect(
          yield* pg.query(
            "SELECT column_name FROM information_schema.columns WHERE table_schema = 'drizzle' AND table_name = '__drizzle_migrations' ORDER BY ordinal_position;",
          ),
        ).toEqual([{ column_name: "id" }, { column_name: "hash" }, { column_name: "created_at" }]);

        yield* pg.apply();

        const adopted = yield* pg.history("public");
        expect(adopted.map(({ hash, created_at, name }) => ({ hash, created_at, name }))).toEqual(
          recorded.map((r) => ({
            hash: r.hash,
            created_at: Number(r.created_at) + 417,
            name: r.name,
          })),
        );
        expect(adopted.map((r) => r.name)).toEqual(initialNames);

        yield* pg.apply();
        expect(yield* pg.history("public")).toEqual(adopted);
        expect(yield* pg.query("SELECT * FROM drizzle.__drizzle_migrations ORDER BY id;")).toEqual(
          frozen,
        );
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "adopts drizzle history already in public.__drizzle_migrations in place",
    () =>
      Effect.gen(function* () {
        const pg = yield* makePgDatabase;
        yield* pg.migrateWithDrizzle("public");
        const tableId = () =>
          pg.query("SELECT 'public.__drizzle_migrations'::regclass::oid AS oid;");
        const beforeId = yield* tableId();
        const before = yield* pg.query("SELECT * FROM public.__drizzle_migrations ORDER BY id;");
        expect((yield* pg.history("public")).map((r) => r.name)).toEqual(initialNames);

        yield* pg.apply();
        yield* pg.apply();

        expect(yield* tableId()).toEqual(beforeId);
        expect(yield* pg.query("SELECT * FROM public.__drizzle_migrations ORDER BY id;")).toEqual(
          before,
        );
        expect(yield* pg.drizzleSchemas()).toEqual([]);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "applies migrations to a fresh database without creating the drizzle schema",
    () =>
      Effect.gen(function* () {
        const pg = yield* makePgDatabase;
        expect(yield* pg.drizzleSchemas()).toEqual([]);

        yield* pg.apply();

        const records = yield* readDrizzleDirRecords(fixturesDir);
        const applied = yield* pg.history("public");
        expect(applied.map(({ hash, name }) => ({ hash, name }))).toEqual(
          records.map(({ hash, name }) => ({ hash, name })),
        );
        expect(
          yield* pg.query(
            "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename;",
          ),
        ).toEqual([
          { tablename: "__drizzle_migrations" },
          { tablename: "posts" },
          { tablename: "users" },
        ]);
        yield* pg.apply();
        expect(yield* pg.history("public")).toEqual(applied);
        expect(yield* pg.drizzleSchemas()).toEqual([]);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "fails on unknown drizzle history before creating public.__drizzle_migrations",
    () =>
      Effect.gen(function* () {
        const pg = yield* makePgDatabase;
        yield* pg.migrateWithDrizzle();
        yield* pg.query(
          "INSERT INTO drizzle.__drizzle_migrations (hash, created_at, name) VALUES ($1, $2, $3);",
          ["unknown-hash", Date.UTC(2024, 0, 3), "20240103000000_unknown"],
        );
        const frozen = yield* pg.query("SELECT * FROM drizzle.__drizzle_migrations ORDER BY id;");

        const result = yield* Effect.result(pg.apply());
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("MigrationHistoryConflictError");
          expect(result.failure.message).toContain("drizzle.__drizzle_migrations");
          expect(result.failure.message).toContain("20240103000000_unknown");
        }
        expect(
          yield* pg.query("SELECT to_regclass('public.__drizzle_migrations')::text AS name;"),
        ).toEqual([{ name: null }]);
        expect(yield* pg.query("SELECT * FROM drizzle.__drizzle_migrations ORDER BY id;")).toEqual(
          frozen,
        );
      }),
    { tags: ["unit", "local"] },
  );
});
