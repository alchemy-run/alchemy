import { Database } from "bun:sqlite";
import {
  applyMigrations,
  MigrationError,
  migrationsAttrs,
  normalizeMigrationsInput,
  readDrizzleDirRecords,
  runMigrations,
  stampedOf,
  type DrizzleSourceOptions,
  type SqlExecutor,
} from "@alchemy.run/sql/Migrations";
import { hashMigrations } from "@alchemy.run/sql/SqlFile";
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

/**
 * #4828: drizzle lets a project move its journal — `migrationsSchema` on
 * Postgres, `migrationsTable` on every dialect. `drizzleSchema` /
 * `drizzleTable` name that source journal explicitly during the one-way
 * adoption; the journal itself stays frozen, as with the default location.
 */

const initialNames = ["20240101000000_init", "20240102000000_add_posts"];

const quotePg = (identifier: string) => `"${identifier.replaceAll('"', '""')}"`;

type PgHistoryRow = {
  hash: string;
  created_at: number | null;
  name: string | null;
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
  /** The user's pre-Alchemy state, produced by drizzle's own migrator. */
  const migrateWithDrizzle = (
    config: { migrationsSchema?: string; migrationsTable?: string } = {},
  ) =>
    Effect.promise(() =>
      pgDrizzleMigrate(pgDrizzle({ client: db }), {
        migrationsFolder: fixturesDir,
        ...config,
      }),
    );
  const history = (schema: string, table = "__drizzle_migrations") =>
    query<PgHistoryRow>(
      `SELECT hash, created_at, name FROM ${quotePg(schema)}.${quotePg(table)} ORDER BY id;`,
    );
  const allRows = (qualified: string) => query(`SELECT * FROM ${qualified} ORDER BY id;`);
  const regclass = (qualified: string) =>
    query<{ name: string | null }>(`SELECT to_regclass($1)::text AS name;`, [qualified]);
  const alchemyNames = (table = "__alchemy_migrations") =>
    query<{ name: string }>(`SELECT name FROM public.${quotePg(table)} ORDER BY id;`).pipe(
      Effect.map((rows) => rows.map((r) => r.name)),
    );
  return { query, executor, migrateWithDrizzle, history, allRows, regclass, alchemyNames };
});

/** Records every statement the executor runs, delegating to the real one. */
const recording = (executor: SqlExecutor) => {
  const statements: string[] = [];
  const recorder: SqlExecutor = {
    ...executor,
    query: (sql, params) => {
      statements.push(sql);
      return executor.query(sql, params);
    },
    batch: (batch) => {
      statements.push(...batch);
      return executor.batch(batch);
    },
  };
  return { statements, executor: recorder };
};

describe("postgres drizzle adoption from a custom journal location (#4828)", (it) => {
  it.effect(
    "adopts drizzle history from a custom schema and leaves that journal intact",
    () =>
      Effect.gen(function* () {
        const pg = yield* makePgDatabase;
        yield* pg.migrateWithDrizzle({ migrationsSchema: "app_migrations" });
        const frozen = yield* pg.allRows("app_migrations.__drizzle_migrations");
        const source = yield* pg.history("app_migrations");
        expect(source.map((r) => r.name)).toEqual(initialNames);

        yield* applyMigrations({
          resolved: {
            dir: fixturesDir,
            table: "__alchemy_migrations",
            drizzleSchema: "app_migrations",
          },
          executor: pg.executor,
        });

        const adopted = yield* pg.history("public", "__alchemy_migrations");
        expect(adopted.map((r) => r.name)).toEqual(initialNames);
        expect(adopted.map((r) => r.hash)).toEqual(source.map((r) => r.hash));
        expect(yield* pg.allRows("app_migrations.__drizzle_migrations")).toEqual(frozen);
        expect(yield* pg.query("SELECT id FROM users;")).toEqual([]);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "reads only the configured schema when an unrelated drizzle journal coexists",
    () =>
      Effect.gen(function* () {
        const pg = yield* makePgDatabase;
        yield* pg.migrateWithDrizzle({ migrationsSchema: "app_migrations" });
        yield* pg.executor.batch([
          "CREATE SCHEMA drizzle;",
          "CREATE TABLE drizzle.__drizzle_migrations (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint, name text, applied_at timestamptz);",
          `INSERT INTO drizzle.__drizzle_migrations (hash, created_at, name) VALUES (repeat('a', 64), 1609459200000, '20210101000000_legacy');`,
        ]);
        const frozenApp = yield* pg.allRows("app_migrations.__drizzle_migrations");
        const frozenLegacy = yield* pg.allRows("drizzle.__drizzle_migrations");

        yield* applyMigrations({
          resolved: {
            dir: fixturesDir,
            table: "__alchemy_migrations",
            drizzleSchema: "app_migrations",
          },
          executor: pg.executor,
        });

        expect(yield* pg.alchemyNames()).toEqual(initialNames);
        expect(yield* pg.allRows("app_migrations.__drizzle_migrations")).toEqual(frozenApp);
        expect(yield* pg.allRows("drizzle.__drizzle_migrations")).toEqual(frozenLegacy);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "fails when the configured journal is missing, then adopts once the schema is corrected",
    () =>
      Effect.gen(function* () {
        const pg = yield* makePgDatabase;
        yield* pg.migrateWithDrizzle({ migrationsSchema: "app_migrations" });

        const missing = yield* Effect.result(
          applyMigrations({
            resolved: {
              dir: fixturesDir,
              table: "__alchemy_migrations",
              drizzleSchema: "missing_schema",
            },
            executor: pg.executor,
          }),
        );
        expect(Result.isFailure(missing)).toBe(true);
        if (Result.isFailure(missing)) {
          expect(missing.failure._tag).toBe("MigrationError");
          expect(missing.failure.message).toContain("missing_schema");
        }
        // No empty bookkeeping table, and no replayed SQL.
        expect(yield* pg.regclass("public.__alchemy_migrations")).toEqual([{ name: null }]);
        expect(yield* pg.regclass("public.users")).toEqual([{ name: "users" }]);

        yield* applyMigrations({
          resolved: {
            dir: fixturesDir,
            table: "__alchemy_migrations",
            drizzleSchema: "app_migrations",
          },
          executor: pg.executor,
        });
        expect(yield* pg.alchemyNames()).toEqual(initialNames);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "fails when the configured journal has an incompatible column layout",
    () =>
      Effect.gen(function* () {
        const pg = yield* makePgDatabase;
        yield* pg.executor.batch([
          "CREATE SCHEMA app_migrations;",
          "CREATE TABLE app_migrations.__drizzle_migrations (id int, note text);",
          "INSERT INTO app_migrations.__drizzle_migrations (id, note) VALUES (1, 'not a journal');",
        ]);

        const result = yield* Effect.result(
          applyMigrations({
            resolved: {
              dir: fixturesDir,
              table: "__alchemy_migrations",
              drizzleSchema: "app_migrations",
            },
            executor: pg.executor,
          }),
        );
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("MigrationError");
        }
        expect(yield* pg.regclass("public.__alchemy_migrations")).toEqual([{ name: null }]);
        expect(yield* pg.regclass("public.users")).toEqual([{ name: null }]);
        expect(yield* pg.allRows("app_migrations.__drizzle_migrations")).toEqual([
          { id: 1, note: "not a journal" },
        ]);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "adopts drizzle-orm 0.x history from a custom schema and reconstructs names",
    () =>
      Effect.gen(function* () {
        const pg = yield* makePgDatabase;
        yield* pg.migrateWithDrizzle({ migrationsSchema: "app_migrations" });
        const recorded = yield* pg.history("app_migrations");
        // Reduce the history to the columns drizzle-orm 0.x kept.
        yield* pg.executor.batch([
          "ALTER TABLE app_migrations.__drizzle_migrations DROP COLUMN name, DROP COLUMN applied_at;",
          "UPDATE app_migrations.__drizzle_migrations SET created_at = created_at + 417;",
        ]);
        const frozen = yield* pg.allRows("app_migrations.__drizzle_migrations");

        yield* applyMigrations({
          resolved: {
            dir: fixturesDir,
            table: "__alchemy_migrations",
            drizzleSchema: "app_migrations",
          },
          executor: pg.executor,
        });

        const adopted = yield* pg.history("public", "__alchemy_migrations");
        expect(adopted).toEqual(
          recorded.map((r) => ({
            hash: r.hash,
            created_at: Number(r.created_at) + 417,
            name: r.name,
          })),
        );
        expect(adopted.map((r) => r.name)).toEqual(initialNames);
        expect(yield* pg.allRows("app_migrations.__drizzle_migrations")).toEqual(frozen);
        expect(yield* pg.regclass("public.posts")).toEqual([{ name: "posts" }]);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "adopts drizzle history from a custom table in a custom schema",
    () =>
      Effect.gen(function* () {
        const pg = yield* makePgDatabase;
        yield* pg.migrateWithDrizzle({
          migrationsSchema: "app_migrations",
          migrationsTable: "custom_journal",
        });
        const frozen = yield* pg.allRows("app_migrations.custom_journal");
        expect((yield* pg.history("app_migrations", "custom_journal")).map((r) => r.name)).toEqual(
          initialNames,
        );

        yield* applyMigrations({
          resolved: {
            dir: fixturesDir,
            table: "__alchemy_migrations",
            drizzleSchema: "app_migrations",
            drizzleTable: "custom_journal",
          },
          executor: pg.executor,
        });

        expect(yield* pg.alchemyNames()).toEqual(initialNames);
        expect(yield* pg.allRows("app_migrations.custom_journal")).toEqual(frozen);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "adopts public.__drizzle_migrations in place when it is both the source and the table",
    () =>
      Effect.gen(function* () {
        const pg = yield* makePgDatabase;
        yield* pg.migrateWithDrizzle({ migrationsSchema: "public" });
        const tableId = () =>
          pg.query("SELECT 'public.__drizzle_migrations'::regclass::oid AS oid;");
        const beforeId = yield* tableId();
        const before = yield* pg.allRows("public.__drizzle_migrations");

        const apply = () =>
          applyMigrations({
            resolved: {
              dir: fixturesDir,
              table: "__drizzle_migrations",
              drizzleSchema: "public",
            },
            executor: pg.executor,
          });
        yield* apply();
        yield* apply();

        expect(yield* tableId()).toEqual(beforeId);
        expect(yield* pg.allRows("public.__drizzle_migrations")).toEqual(before);
        expect(yield* pg.regclass("public.__alchemy_migrations")).toEqual([{ name: null }]);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "creates public.__drizzle_migrations and applies on a fresh database when source and table coincide",
    () =>
      Effect.gen(function* () {
        const pg = yield* makePgDatabase;
        const apply = () =>
          applyMigrations({
            resolved: {
              dir: fixturesDir,
              table: "__drizzle_migrations",
              drizzleSchema: "public",
            },
            executor: pg.executor,
          });
        yield* apply();
        const applied = yield* pg.history("public");
        expect(applied.map((r) => r.name)).toEqual(initialNames);
        yield* apply();
        expect(yield* pg.history("public")).toEqual(applied);
        expect(
          yield* pg.query("SELECT nspname FROM pg_namespace WHERE nspname = 'drizzle';"),
        ).toEqual([]);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "stays idempotent after adoption even if the drizzle journal is dropped",
    () =>
      Effect.gen(function* () {
        const pg = yield* makePgDatabase;
        yield* pg.migrateWithDrizzle({ migrationsSchema: "app_migrations" });
        const apply = () =>
          applyMigrations({
            resolved: {
              dir: fixturesDir,
              table: "__alchemy_migrations",
              drizzleSchema: "app_migrations",
            },
            executor: pg.executor,
          });
        yield* apply();
        const adopted = yield* pg.allRows("public.__alchemy_migrations");
        expect(adopted.length).toBe(2);

        yield* pg.query("DROP SCHEMA app_migrations CASCADE;");
        yield* apply();
        expect(yield* pg.allRows("public.__alchemy_migrations")).toEqual(adopted);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "quotes a custom schema whose name has uppercase letters",
    () =>
      Effect.gen(function* () {
        const pg = yield* makePgDatabase;
        yield* pg.migrateWithDrizzle({ migrationsSchema: "AppMigrations" });
        expect(
          yield* pg.query(
            "SELECT nspname FROM pg_namespace WHERE nspname IN ('AppMigrations', 'appmigrations') ORDER BY nspname;",
          ),
        ).toEqual([{ nspname: "AppMigrations" }]);
        const frozen = yield* pg.allRows('"AppMigrations".__drizzle_migrations');

        yield* applyMigrations({
          resolved: {
            dir: fixturesDir,
            table: "__alchemy_migrations",
            drizzleSchema: "AppMigrations",
          },
          executor: pg.executor,
        });

        expect(yield* pg.alchemyNames()).toEqual(initialNames);
        expect(yield* pg.allRows('"AppMigrations".__drizzle_migrations')).toEqual(frozen);
      }),
    { tags: ["unit", "local"] },
  );

  for (const blank of [
    { drizzleSchema: "" },
    { drizzleSchema: "   " },
    { drizzleTable: "" },
    { drizzleTable: "   " },
  ] as const) {
    it.effect(
      `rejects ${JSON.stringify(blank)} before running any SQL`,
      () =>
        Effect.gen(function* () {
          const pg = yield* makePgDatabase;
          yield* pg.migrateWithDrizzle({ migrationsSchema: "app_migrations" });
          const recorder = recording(pg.executor);

          const result = yield* Effect.result(
            applyMigrations({
              resolved: { dir: fixturesDir, table: "__alchemy_migrations", ...blank },
              executor: recorder.executor,
            }),
          );
          expect(Result.isFailure(result)).toBe(true);
          if (Result.isFailure(result)) {
            expect(result.failure._tag).toBe("MigrationError");
          }
          expect(recorder.statements).toEqual([]);
          expect(yield* pg.regclass("public.__alchemy_migrations")).toEqual([{ name: null }]);
        }),
      { tags: ["unit", "local"] },
    );
  }

  it.effect(
    "rejects an explicit drizzle journal with a row that has no migration name",
    () =>
      Effect.gen(function* () {
        const pg = yield* makePgDatabase;
        yield* pg.executor.batch([
          "CREATE SCHEMA app_migrations;",
          "CREATE TABLE app_migrations.__drizzle_migrations (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint, name text, applied_at timestamptz);",
          "INSERT INTO app_migrations.__drizzle_migrations (hash, created_at, name) VALUES (repeat('a', 64), 1704067200000, NULL);",
        ]);

        const result = yield* Effect.result(
          applyMigrations({
            resolved: {
              dir: fixturesDir,
              table: "__alchemy_migrations",
              drizzleSchema: "app_migrations",
            },
            executor: pg.executor,
          }),
        );
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("MigrationError");
          expect(result.failure.message).toContain("no migration name");
        }
        expect(yield* pg.regclass("public.__alchemy_migrations")).toEqual([{ name: null }]);
        expect(yield* pg.regclass("public.users")).toEqual([{ name: null }]);
      }),
    { tags: ["unit", "local"] },
  );
});

describe("sqlite drizzle adoption from a custom journal table (#4828)", (it) => {
  it.effect(
    "adopts drizzle history from a custom migrationsTable and leaves it intact",
    () =>
      Effect.gen(function* () {
        const db = new Database(":memory:");
        yield* Effect.sync(() =>
          drizzleMigrate(drizzle({ client: db }), {
            migrationsFolder: fixturesDir,
            migrationsTable: "my_journal",
          }),
        );
        const frozen = rowsOf(db, "my_journal");
        expect(frozen.length).toBe(2);

        yield* applyMigrations({
          resolved: { dir: fixturesDir, table: "__alchemy_migrations", drizzleTable: "my_journal" },
          executor: makeSqliteExecutor(db),
        });

        const ours = rowsOf(db, "__alchemy_migrations");
        expect(ours.map((r) => r.name)).toEqual(initialNames);
        expect(ours.map((r) => r.hash)).toEqual(frozen.map((r) => r.hash));
        expect(rowsOf(db, "my_journal")).toEqual(frozen);
        expect(tableNames(db)).not.toContain("__drizzle_migrations");
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "fails when the configured journal table is missing without creating __alchemy_migrations",
    () =>
      Effect.gen(function* () {
        const db = new Database(":memory:");
        yield* Effect.sync(() =>
          drizzleMigrate(drizzle({ client: db }), {
            migrationsFolder: fixturesDir,
            migrationsTable: "my_journal",
          }),
        );

        const result = yield* Effect.result(
          applyMigrations({
            resolved: {
              dir: fixturesDir,
              table: "__alchemy_migrations",
              drizzleTable: "missing_journal",
            },
            executor: makeSqliteExecutor(db),
          }),
        );
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("MigrationError");
        }
        expect(tableNames(db)).not.toContain("__alchemy_migrations");
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "rejects drizzleSchema on sqlite, which has no drizzle journal schemas",
    () =>
      Effect.gen(function* () {
        const db = new Database(":memory:");
        yield* Effect.sync(() =>
          drizzleMigrate(drizzle({ client: db }), { migrationsFolder: fixturesDir }),
        );
        const recorder = recording(makeSqliteExecutor(db));

        const result = yield* Effect.result(
          applyMigrations({
            resolved: { dir: fixturesDir, table: "__alchemy_migrations", drizzleSchema: "custom" },
            executor: recorder.executor,
          }),
        );
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("MigrationError");
        }
        expect(recorder.statements).toEqual([]);
        expect(tableNames(db)).not.toContain("__alchemy_migrations");
      }),
    { tags: ["unit", "local"] },
  );
});

describe("postgres drizzle adoption from the default drizzle schema (#4824)", (it) => {
  it.effect(
    "copies drizzle v1 history from the drizzle schema without replaying",
    () =>
      Effect.gen(function* () {
        const pg = yield* makePgDatabase;
        yield* pg.migrateWithDrizzle();
        const frozen = yield* pg.allRows("drizzle.__drizzle_migrations");
        const drizzleRows = yield* pg.history("drizzle");
        expect(drizzleRows.map((r) => r.name)).toEqual(initialNames);
        yield* pg.query("INSERT INTO users (id, name) VALUES (1, 'existing');");

        const apply = (dir = fixturesDir) =>
          applyMigrations({
            resolved: { dir, table: "__drizzle_migrations" },
            executor: pg.executor,
          });
        yield* apply();

        const adopted = yield* pg.allRows("public.__drizzle_migrations");
        expect(yield* pg.history("public")).toEqual(drizzleRows);
        expect(yield* pg.allRows("drizzle.__drizzle_migrations")).toEqual(frozen);

        // A second deploy changes nothing.
        yield* apply();
        expect(yield* pg.allRows("public.__drizzle_migrations")).toEqual(adopted);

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
        yield* apply(dir);
        yield* apply(dir);

        const after = yield* pg.query<{
          id: number;
          hash: string;
          created_at: number | null;
          name: string | null;
          applied_at: Date | null;
        }>("SELECT * FROM public.__drizzle_migrations ORDER BY id;");
        expect(after.length).toBe(3);
        expect(after.slice(0, 2)).toEqual(adopted);
        const records = yield* readDrizzleDirRecords(dir);
        const added = after[2]!;
        expect(added).toMatchObject({
          hash: records[2]!.hash,
          created_at: records[2]!.createdAtMillis,
          name: next,
          applied_at: expect.anything(),
        });
        expect(added.applied_at).not.toBeNull();
        expect(yield* pg.query("SELECT to_regclass('public.comments')::text AS name;")).toEqual([
          { name: "comments" },
        ]);
        expect(yield* pg.query("SELECT * FROM users;")).toEqual([{ id: 1, name: "existing" }]);
        expect(yield* pg.allRows("drizzle.__drizzle_migrations")).toEqual(frozen);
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
        const frozen = yield* pg.allRows("drizzle.__drizzle_migrations");
        expect(
          yield* pg.query(
            "SELECT column_name FROM information_schema.columns WHERE table_schema = 'drizzle' AND table_name = '__drizzle_migrations' ORDER BY ordinal_position;",
          ),
        ).toEqual([{ column_name: "id" }, { column_name: "hash" }, { column_name: "created_at" }]);

        yield* applyMigrations({
          resolved: { dir: fixturesDir, table: "__drizzle_migrations" },
          executor: pg.executor,
        });

        const adopted = yield* pg.history("public");
        expect(adopted.map(({ hash, created_at, name }) => ({ hash, created_at, name }))).toEqual(
          recorded.map((r) => ({
            hash: r.hash,
            created_at: Number(r.created_at) + 417,
            name: r.name,
          })),
        );
        expect(adopted.map((r) => r.name)).toEqual(initialNames);

        yield* applyMigrations({
          resolved: { dir: fixturesDir, table: "__drizzle_migrations" },
          executor: pg.executor,
        });
        expect(yield* pg.history("public")).toEqual(adopted);
        expect(yield* pg.allRows("drizzle.__drizzle_migrations")).toEqual(frozen);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "adopts drizzle history already in public.__drizzle_migrations in place",
    () =>
      Effect.gen(function* () {
        const pg = yield* makePgDatabase;
        yield* pg.migrateWithDrizzle({ migrationsSchema: "public" });
        const tableId = () =>
          pg.query("SELECT 'public.__drizzle_migrations'::regclass::oid AS oid;");
        const beforeId = yield* tableId();
        const before = yield* pg.allRows("public.__drizzle_migrations");
        expect((yield* pg.history("public")).map((r) => r.name)).toEqual(initialNames);

        yield* applyMigrations({
          resolved: { dir: fixturesDir, table: "__drizzle_migrations" },
          executor: pg.executor,
        });
        yield* applyMigrations({
          resolved: { dir: fixturesDir, table: "__drizzle_migrations" },
          executor: pg.executor,
        });

        expect(yield* tableId()).toEqual(beforeId);
        expect(yield* pg.allRows("public.__drizzle_migrations")).toEqual(before);
        expect(
          yield* pg.query("SELECT nspname FROM pg_namespace WHERE nspname = 'drizzle';"),
        ).toEqual([]);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "applies migrations to a fresh database without creating the drizzle schema",
    () =>
      Effect.gen(function* () {
        const pg = yield* makePgDatabase;
        expect(
          yield* pg.query("SELECT nspname FROM pg_namespace WHERE nspname = 'drizzle';"),
        ).toEqual([]);

        yield* applyMigrations({
          resolved: { dir: fixturesDir, table: "__drizzle_migrations" },
          executor: pg.executor,
        });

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
        yield* applyMigrations({
          resolved: { dir: fixturesDir, table: "__drizzle_migrations" },
          executor: pg.executor,
        });
        expect(yield* pg.history("public")).toEqual(applied);
        expect(
          yield* pg.query("SELECT nspname FROM pg_namespace WHERE nspname = 'drizzle';"),
        ).toEqual([]);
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
        const frozen = yield* pg.allRows("drizzle.__drizzle_migrations");

        const result = yield* Effect.result(
          applyMigrations({
            resolved: { dir: fixturesDir, table: "__drizzle_migrations" },
            executor: pg.executor,
          }),
        );
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("MigrationHistoryConflictError");
          expect(result.failure.message).toContain("drizzle.__drizzle_migrations");
          expect(result.failure.message).toContain("20240103000000_unknown");
        }
        expect(
          yield* pg.query("SELECT to_regclass('public.__drizzle_migrations')::text AS name;"),
        ).toEqual([{ name: null }]);
        expect(yield* pg.allRows("drizzle.__drizzle_migrations")).toEqual(frozen);
      }),
    { tags: ["unit", "local"] },
  );
});

describe("postgres drizzle adoption options (#4828)", (it) => {
  it.effect(
    "adopts drizzle history from a custom table in the default drizzle schema",
    () =>
      Effect.gen(function* () {
        const pg = yield* makePgDatabase;
        yield* pg.migrateWithDrizzle({ migrationsTable: "custom_journal" });
        const frozen = yield* pg.allRows("drizzle.custom_journal");
        expect((yield* pg.history("drizzle", "custom_journal")).map((r) => r.name)).toEqual(
          initialNames,
        );

        yield* applyMigrations({
          resolved: {
            dir: fixturesDir,
            table: "__alchemy_migrations",
            drizzleTable: "custom_journal",
          },
          executor: pg.executor,
        });

        expect(yield* pg.alchemyNames()).toEqual(initialNames);
        expect(yield* pg.allRows("drizzle.custom_journal")).toEqual(frozen);
        expect(yield* pg.regclass("public.__drizzle_migrations")).toEqual([{ name: null }]);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "adopts a custom drizzle table in place when it is both the source and the table",
    () =>
      Effect.gen(function* () {
        const pg = yield* makePgDatabase;
        yield* pg.migrateWithDrizzle({
          migrationsSchema: "public",
          migrationsTable: "custom_journal",
        });
        const tableId = () => pg.query("SELECT 'public.custom_journal'::regclass::oid AS oid;");
        const beforeId = yield* tableId();
        const before = yield* pg.allRows("public.custom_journal");
        const apply = () =>
          applyMigrations({
            resolved: {
              dir: fixturesDir,
              table: "custom_journal",
              drizzleSchema: "public",
              drizzleTable: "custom_journal",
            },
            executor: pg.executor,
          });
        yield* apply();
        yield* apply();

        expect(yield* tableId()).toEqual(beforeId);
        expect(yield* pg.allRows("public.custom_journal")).toEqual(before);
        expect(yield* pg.regclass("public.__alchemy_migrations")).toEqual([{ name: null }]);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "quotes a custom drizzle table whose name has uppercase letters",
    () =>
      Effect.gen(function* () {
        const pg = yield* makePgDatabase;
        yield* pg.migrateWithDrizzle({ migrationsTable: "CustomJournal" });
        const frozen = yield* pg.allRows('drizzle."CustomJournal"');
        expect((yield* pg.history("drizzle", "CustomJournal")).map((r) => r.name)).toEqual(
          initialNames,
        );

        yield* applyMigrations({
          resolved: {
            dir: fixturesDir,
            table: "__alchemy_migrations",
            drizzleTable: "CustomJournal",
          },
          executor: pg.executor,
        });

        expect(yield* pg.alchemyNames()).toEqual(initialNames);
        expect(yield* pg.allRows('drizzle."CustomJournal"')).toEqual(frozen);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "rejects an explicit drizzle journal whose columns are incomplete with a friendly error",
    () =>
      Effect.gen(function* () {
        const pg = yield* makePgDatabase;
        yield* pg.executor.batch([
          "CREATE SCHEMA app_migrations;",
          "CREATE TABLE app_migrations.__drizzle_migrations (id int, hash text, name text);",
          "INSERT INTO app_migrations.__drizzle_migrations (id, hash, name) VALUES (1, 'h', '20240101000000_init');",
        ]);
        const frozen = yield* pg.allRows("app_migrations.__drizzle_migrations");

        const result = yield* Effect.result(
          applyMigrations({
            resolved: {
              dir: fixturesDir,
              table: "__alchemy_migrations",
              drizzleSchema: "app_migrations",
            },
            executor: pg.executor,
          }),
        );
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("MigrationError");
          expect(result.failure.message).toMatch(
            /unrecognized column layout|not a drizzle journal/,
          );
        }
        expect(yield* pg.regclass("public.__alchemy_migrations")).toEqual([{ name: null }]);
        expect(yield* pg.allRows("app_migrations.__drizzle_migrations")).toEqual(frozen);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "runMigrations propagates drizzleSchema and drizzleTable and keeps them out of attributes",
    () =>
      Effect.gen(function* () {
        const pg = yield* makePgDatabase;
        yield* pg.migrateWithDrizzle({
          migrationsSchema: "app_migrations",
          migrationsTable: "custom_journal",
        });
        const frozen = yield* pg.allRows("app_migrations.custom_journal");
        const input = normalizeMigrationsInput({
          dir: fixturesDir,
          table: "__alchemy_migrations",
          drizzleSchema: "app_migrations",
          drizzleTable: "custom_journal",
        });
        const run = yield* runMigrations({
          input,
          stamped: {},
          withExecutor: (apply) => apply(pg.executor),
        });
        expect(run.resolved).toEqual({
          dir: fixturesDir,
          table: "__alchemy_migrations",
          drizzleSchema: "app_migrations",
          drizzleTable: "custom_journal",
        });
        expect(yield* pg.alchemyNames()).toEqual(initialNames);
        expect(yield* pg.allRows("app_migrations.custom_journal")).toEqual(frozen);
        const attrs = migrationsAttrs({ input, run, output: undefined });
        expect(attrs).toEqual({
          migrationsDir: fixturesDir,
          migrationsTable: "__alchemy_migrations",
          migrationsHashes: run.hashes,
        });
        expect("drizzleSchema" in attrs).toBe(false);
        expect("drizzleTable" in attrs).toBe(false);
        const stamped = stampedOf(attrs);
        expect(stamped).toEqual({ table: "__alchemy_migrations" });
        expect("drizzleSchema" in stamped).toBe(false);
        expect("drizzleTable" in stamped).toBe(false);

        const second = yield* runMigrations({
          input,
          stamped,
          withExecutor: (apply) => apply(pg.executor),
        });
        expect(second.resolved).toEqual(run.resolved);
        expect(second.hashes).toEqual(run.hashes);
        expect(yield* pg.alchemyNames()).toEqual(initialNames);
        expect(yield* pg.allRows("app_migrations.custom_journal")).toEqual(frozen);
      }),
    { tags: ["unit", "local"] },
  );
});

describe("sqlite drizzle adoption options (#4828)", (it) => {
  it.effect(
    "adopts drizzle-orm 0.x history from a custom journal table",
    () =>
      Effect.gen(function* () {
        const reference = new Database(":memory:");
        yield* Effect.sync(() =>
          drizzleMigrate(drizzle({ client: reference }), { migrationsFolder: fixturesDir }),
        );
        const recorded = reference
          .query("SELECT hash, created_at FROM __drizzle_migrations ORDER BY id;")
          .all() as Array<{ hash: string; created_at: number }>;
        const db = new Database(":memory:");
        db.run(
          "CREATE TABLE my_journal (id INTEGER PRIMARY KEY, hash text NOT NULL, created_at numeric);",
        );
        db.run("INSERT INTO my_journal (hash, created_at) VALUES (?, ?);", [
          recorded[0]!.hash,
          Number(recorded[0]!.created_at) + 417,
        ]);
        db.run("CREATE TABLE users (id integer PRIMARY KEY NOT NULL, name text NOT NULL);");
        db.run("CREATE UNIQUE INDEX users_name_unique ON users (name);");

        yield* applyMigrations({
          resolved: {
            dir: fixturesDir,
            table: "__alchemy_migrations",
            drizzleTable: "my_journal",
          },
          executor: makeSqliteExecutor(db),
        });

        const ours = rowsOf(db, "__alchemy_migrations");
        expect(ours.map((r) => r.name)).toEqual(initialNames);
        expect(ours.map((r) => r.hash)).toEqual(recorded.map((r) => r.hash));
        expect(db.query("SELECT name FROM pragma_table_info('my_journal');").all()).toEqual([
          { name: "id" },
          { name: "hash" },
          { name: "created_at" },
        ]);
        expect(tableNames(db)).toContain("posts");
        expect(tableNames(db)).not.toContain("__drizzle_migrations");
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "fails when the configured journal table has an incompatible layout",
    () =>
      Effect.gen(function* () {
        const db = new Database(":memory:");
        db.run("CREATE TABLE my_journal (id int, hash text, note text);");
        db.run("INSERT INTO my_journal (id, hash, note) VALUES (1, 'h', 'not a journal');");
        const result = yield* Effect.result(
          applyMigrations({
            resolved: {
              dir: fixturesDir,
              table: "__alchemy_migrations",
              drizzleTable: "my_journal",
            },
            executor: makeSqliteExecutor(db),
          }),
        );
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("MigrationError");
          expect(result.failure.message).toMatch(
            /unrecognized column layout|not a drizzle journal/,
          );
        }
        expect(tableNames(db)).not.toContain("__alchemy_migrations");
        expect(tableNames(db)).not.toContain("users");
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "rejects a blank drizzleTable before running any SQL",
    () =>
      Effect.gen(function* () {
        const db = new Database(":memory:");
        const recorder = recording(makeSqliteExecutor(db));
        const result = yield* Effect.result(
          applyMigrations({
            resolved: { dir: fixturesDir, table: "__alchemy_migrations", drizzleTable: "   " },
            executor: recorder.executor,
          }),
        );
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("MigrationError");
        }
        expect(recorder.statements).toEqual([]);
        expect(tableNames(db)).not.toContain("__alchemy_migrations");
      }),
    { tags: ["unit", "local"] },
  );

  for (const blank of [{ drizzleSchema: "" }, { drizzleSchema: "   " }] as const) {
    it.effect(
      `rejects ${JSON.stringify(blank)} on sqlite before running any SQL`,
      () =>
        Effect.gen(function* () {
          const db = new Database(":memory:");
          const recorder = recording(makeSqliteExecutor(db));
          const result = yield* Effect.result(
            applyMigrations({
              resolved: { dir: fixturesDir, table: "__alchemy_migrations", ...blank },
              executor: recorder.executor,
            }),
          );
          expect(Result.isFailure(result)).toBe(true);
          if (Result.isFailure(result)) {
            expect(result.failure._tag).toBe("MigrationError");
          }
          expect(recorder.statements).toEqual([]);
          expect(tableNames(db)).not.toContain("__alchemy_migrations");
        }),
      { tags: ["unit", "local"] },
    );
  }

  it.effect(
    "adopts a custom journal table in place when it is both the source and the table",
    () =>
      Effect.gen(function* () {
        const db = new Database(":memory:");
        yield* Effect.sync(() =>
          drizzleMigrate(drizzle({ client: db }), {
            migrationsFolder: fixturesDir,
            migrationsTable: "my_journal",
          }),
        );
        const frozen = rowsOf(db, "my_journal");
        const apply = () =>
          applyMigrations({
            resolved: { dir: fixturesDir, table: "my_journal", drizzleTable: "my_journal" },
            executor: makeSqliteExecutor(db),
          });
        yield* apply();
        yield* apply();
        expect(rowsOf(db, "my_journal")).toEqual(frozen);
        expect(tableNames(db)).not.toContain("__alchemy_migrations");
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "creates __drizzle_migrations and applies on a fresh database when table and drizzleTable coincide",
    () =>
      Effect.gen(function* () {
        const db = new Database(":memory:");
        const apply = () =>
          applyMigrations({
            resolved: {
              dir: fixturesDir,
              table: "__drizzle_migrations",
              drizzleTable: "__drizzle_migrations",
            },
            executor: makeSqliteExecutor(db),
          });
        yield* apply();
        const applied = rowsOf(db, "__drizzle_migrations");
        expect(applied.map((r) => r.name)).toEqual(initialNames);
        yield* apply();
        expect(rowsOf(db, "__drizzle_migrations")).toEqual(applied);
        expect(tableNames(db)).not.toContain("__alchemy_migrations");
        expect(tableNames(db)).toEqual(
          expect.arrayContaining(["users", "posts", "__drizzle_migrations"]),
        );
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "adopts an existing __drizzle_migrations in place when table and drizzleTable coincide",
    () =>
      Effect.gen(function* () {
        const db = new Database(":memory:");
        yield* Effect.sync(() =>
          drizzleMigrate(drizzle({ client: db }), { migrationsFolder: fixturesDir }),
        );
        const frozen = rowsOf(db, "__drizzle_migrations");
        const apply = () =>
          applyMigrations({
            resolved: {
              dir: fixturesDir,
              table: "__drizzle_migrations",
              drizzleTable: "__drizzle_migrations",
            },
            executor: makeSqliteExecutor(db),
          });
        yield* apply();
        yield* apply();
        expect(rowsOf(db, "__drizzle_migrations")).toEqual(frozen);
        expect(tableNames(db)).not.toContain("__alchemy_migrations");
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "adopts a custom journal table into __drizzle_migrations when table is __drizzle_migrations",
    () =>
      Effect.gen(function* () {
        const db = new Database(":memory:");
        yield* Effect.sync(() =>
          drizzleMigrate(drizzle({ client: db }), {
            migrationsFolder: fixturesDir,
            migrationsTable: "my_journal",
          }),
        );
        const frozen = rowsOf(db, "my_journal");
        yield* applyMigrations({
          resolved: {
            dir: fixturesDir,
            table: "__drizzle_migrations",
            drizzleTable: "my_journal",
          },
          executor: makeSqliteExecutor(db),
        });
        const ours = rowsOf(db, "__drizzle_migrations");
        expect(ours.map((r) => r.name)).toEqual(initialNames);
        expect(ours.map((r) => r.hash)).toEqual(frozen.map((r) => r.hash));
        expect(rowsOf(db, "my_journal")).toEqual(frozen);
        expect(tableNames(db)).not.toContain("__alchemy_migrations");
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "rejects a destination table with hash and name but no bookkeeping columns",
    () =>
      Effect.gen(function* () {
        const db = new Database(":memory:");
        db.run("CREATE TABLE __alchemy_migrations (hash text NOT NULL, name text);");
        const result = yield* Effect.result(
          applyMigrations({
            resolved: { dir: fixturesDir, table: "__alchemy_migrations" },
            executor: makeSqliteExecutor(db),
          }),
        );
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("MigrationError");
          expect(result.failure.message).toContain("unrecognized column layout");
        }
        expect(tableNames(db)).not.toContain("users");
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "rejects a destination table with a row that has no migration name",
    () =>
      Effect.gen(function* () {
        const db = new Database(":memory:");
        db.run(
          "CREATE TABLE __alchemy_migrations (id INTEGER PRIMARY KEY, hash text NOT NULL, created_at numeric, name text, applied_at TEXT);",
        );
        db.run(
          "INSERT INTO __alchemy_migrations (hash, created_at, name) VALUES ('h', 1704067200000, NULL);",
        );
        const result = yield* Effect.result(
          applyMigrations({
            resolved: { dir: fixturesDir, table: "__alchemy_migrations" },
            executor: makeSqliteExecutor(db),
          }),
        );
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("MigrationError");
          expect(result.failure.message).toContain("no migration name");
        }
        expect(tableNames(db)).not.toContain("users");
      }),
    { tags: ["unit", "local"] },
  );
});

describe("drizzle options public API (#4828)", (it) => {
  it.effect(
    "exports DrizzleSourceOptions from @alchemy.run/sql/Migrations",
    () =>
      Effect.sync(() => {
        const options: DrizzleSourceOptions = {
          drizzleSchema: "app_migrations",
          drizzleTable: "custom_journal",
        };
        expect(options).toEqual({
          drizzleSchema: "app_migrations",
          drizzleTable: "custom_journal",
        });
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "runMigrations propagates drizzleTable, hashes the directory, and keeps options out of attributes",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-mig-run-" });
        yield* fs.copy(fixturesDir, dir);
        const db = new Database(":memory:");
        yield* Effect.sync(() =>
          drizzleMigrate(drizzle({ client: db }), {
            migrationsFolder: dir,
            migrationsTable: "my_journal",
          }),
        );
        const journal = rowsOf(db, "my_journal");
        const input = normalizeMigrationsInput({
          dir,
          table: "__alchemy_migrations",
          drizzleTable: "my_journal",
        });
        const run = yield* runMigrations({
          input,
          stamped: {},
          withExecutor: (apply) => apply(makeSqliteExecutor(db)),
        });
        expect(run.resolved).toEqual({
          dir,
          table: "__alchemy_migrations",
          drizzleTable: "my_journal",
        });
        expect(run.hashes).toEqual(yield* hashMigrations(dir));
        const ours = rowsOf(db, "__alchemy_migrations");
        expect(ours.map((r) => r.name)).toEqual(initialNames);
        expect(ours.map((r) => r.hash)).toEqual(journal.map((r) => r.hash));
        expect(rowsOf(db, "my_journal")).toEqual(journal);
        const attrs = migrationsAttrs({ input, run, output: undefined });
        expect(attrs).toEqual({
          migrationsDir: dir,
          migrationsTable: "__alchemy_migrations",
          migrationsHashes: run.hashes,
        });
        expect("drizzleSchema" in attrs).toBe(false);
        expect("drizzleTable" in attrs).toBe(false);
        const stamped = stampedOf(attrs);
        expect(stamped).toEqual({ table: "__alchemy_migrations" });
        expect("drizzleSchema" in stamped).toBe(false);
        expect("drizzleTable" in stamped).toBe(false);

        const second = yield* runMigrations({
          input,
          stamped,
          withExecutor: (apply) => apply(makeSqliteExecutor(db)),
        });
        expect(second.resolved).toEqual(run.resolved);
        expect(second.hashes).toEqual(run.hashes);
        expect(rowsOf(db, "__alchemy_migrations")).toEqual(ours);
        expect(rowsOf(db, "my_journal")).toEqual(journal);
      }),
    { tags: ["unit", "local"] },
  );
});
