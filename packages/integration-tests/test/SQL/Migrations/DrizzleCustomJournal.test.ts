import { Database } from "bun:sqlite";
import type { MigrationInput as DrizzleMigrationInput } from "@alchemy.run/drizzle";
import {
  applyMigrations,
  MigrationError,
  migrationsAttrs,
  normalizeMigrationsInput,
  runMigrations,
  stampedOf,
  type DrizzleSourceOptions,
  type MigrationsInput,
  type MigrationSource,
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
import * as Result from "effect/Result";
import { makeSqliteExecutor, tableNames } from "./sqlite-executor.ts";

const fixturesDir = new URL("./fixtures/drizzle-v1", import.meta.url).pathname;

const describe = layer(NodeServices.layer);

const rowsOf = (db: Database, table: string) =>
  db.query(`SELECT hash, name FROM ${table} ORDER BY id;`).all() as Array<{
    hash: string;
    name: string;
  }>;

/**
 * #4828: drizzle lets a project move its journal — `migrationsSchema` on
 * Postgres, `migrationsTable` on every dialect. A drizzle `source` names
 * that journal explicitly during the one-way adoption; the journal itself
 * stays frozen, as with the default location.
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
            source: { schema: "app_migrations" },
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
            source: { tool: "drizzle", schema: "app_migrations" },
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
              source: { tool: "drizzle", schema: "missing_schema" },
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
            source: { tool: "drizzle", schema: "app_migrations" },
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
              source: { tool: "drizzle", schema: "app_migrations" },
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
            source: { tool: "drizzle", schema: "app_migrations" },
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
            source: { tool: "drizzle", schema: "app_migrations", table: "custom_journal" },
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
              source: { tool: "drizzle", schema: "public" },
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
              source: { tool: "drizzle", schema: "public" },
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
              source: { tool: "drizzle", schema: "app_migrations" },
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
            source: { tool: "drizzle", schema: "AppMigrations" },
          },
          executor: pg.executor,
        });

        expect(yield* pg.alchemyNames()).toEqual(initialNames);
        expect(yield* pg.allRows('"AppMigrations".__drizzle_migrations')).toEqual(frozen);
      }),
    { tags: ["unit", "local"] },
  );

  for (const blank of [
    { source: { tool: "drizzle", schema: "" } },
    { source: { tool: "drizzle", schema: "   " } },
    { source: { tool: "drizzle", table: "" } },
    { source: { tool: "drizzle", table: "   " } },
    { source: { schema: "" } },
    { source: { schema: "   " } },
    { source: { table: "" } },
    { source: { table: "   " } },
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
              source: { tool: "drizzle", schema: "app_migrations" },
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
          resolved: {
            dir: fixturesDir,
            table: "__alchemy_migrations",
            source: { tool: "drizzle", table: "my_journal" },
          },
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
              source: { tool: "drizzle", table: "missing_journal" },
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
    "rejects a drizzle source.schema on sqlite, which has no drizzle journal schemas",
    () =>
      Effect.gen(function* () {
        const db = new Database(":memory:");
        yield* Effect.sync(() =>
          drizzleMigrate(drizzle({ client: db }), { migrationsFolder: fixturesDir }),
        );
        const recorder = recording(makeSqliteExecutor(db));

        const result = yield* Effect.result(
          applyMigrations({
            resolved: {
              dir: fixturesDir,
              table: "__alchemy_migrations",
              source: { tool: "drizzle", schema: "custom" },
            },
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
            source: { tool: "drizzle", table: "custom_journal" },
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
              source: { tool: "drizzle", schema: "public", table: "custom_journal" },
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
            source: { tool: "drizzle", table: "CustomJournal" },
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
              source: { tool: "drizzle", schema: "app_migrations" },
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
    "runMigrations propagates source and keeps it out of attributes",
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
          source: { tool: "drizzle", schema: "app_migrations", table: "custom_journal" },
        });
        const run = yield* runMigrations({
          input,
          stamped: {},
          withExecutor: (apply) => apply(pg.executor),
        });
        expect(run.resolved).toEqual({
          dir: fixturesDir,
          table: "__alchemy_migrations",
          source: { tool: "drizzle", schema: "app_migrations", table: "custom_journal" },
        });
        expect(yield* pg.alchemyNames()).toEqual(initialNames);
        expect(yield* pg.allRows("app_migrations.custom_journal")).toEqual(frozen);
        const attrs = migrationsAttrs({ input, run, output: undefined });
        expect(attrs).toEqual({
          migrationsDir: fixturesDir,
          migrationsTable: "__alchemy_migrations",
          migrationsHashes: run.hashes,
        });
        expect("source" in attrs).toBe(false);
        const stamped = stampedOf(attrs);
        expect(stamped).toEqual({ table: "__alchemy_migrations" });
        expect("source" in stamped).toBe(false);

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
            source: { tool: "drizzle", table: "my_journal" },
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
              source: { tool: "drizzle", table: "my_journal" },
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
    "rejects a blank source.table before running any SQL",
    () =>
      Effect.gen(function* () {
        const db = new Database(":memory:");
        const recorder = recording(makeSqliteExecutor(db));
        const result = yield* Effect.result(
          applyMigrations({
            resolved: {
              dir: fixturesDir,
              table: "__alchemy_migrations",
              source: { tool: "drizzle", table: "   " },
            },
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

  for (const blank of [
    { source: { tool: "drizzle", schema: "" } },
    { source: { tool: "drizzle", schema: "   " } },
    { source: { schema: "" } },
    { source: { schema: "   " } },
    { source: { table: "" } },
    { source: { table: "   " } },
  ] as const) {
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
            resolved: {
              dir: fixturesDir,
              table: "my_journal",
              source: { tool: "drizzle", table: "my_journal" },
            },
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
    "creates __drizzle_migrations and applies on a fresh database when table and source.table coincide",
    () =>
      Effect.gen(function* () {
        const db = new Database(":memory:");
        const apply = () =>
          applyMigrations({
            resolved: {
              dir: fixturesDir,
              table: "__drizzle_migrations",
              source: { tool: "drizzle", table: "__drizzle_migrations" },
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
    "adopts an existing __drizzle_migrations in place when table and source.table coincide",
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
              source: { tool: "drizzle", table: "__drizzle_migrations" },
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
            source: { tool: "drizzle", table: "my_journal" },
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
    "exports DrizzleSourceOptions and MigrationSource from @alchemy.run/sql/Migrations",
    () =>
      Effect.sync(() => {
        const options: DrizzleSourceOptions = {
          schema: "app_migrations",
          table: "custom_journal",
        };
        expect(options).toEqual({
          schema: "app_migrations",
          table: "custom_journal",
        });
        const source: MigrationSource = { tool: "drizzle", ...options };
        expect(source).toEqual({
          tool: "drizzle",
          schema: "app_migrations",
          table: "custom_journal",
        });
        const inferred: MigrationSource = options;
        expect(inferred).toEqual(options);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "exports Drizzle.MigrationInput from @alchemy.run/drizzle",
    () =>
      Effect.sync(() => {
        const input: DrizzleMigrationInput = {
          dir: "./drizzle",
          table: "__alchemy_migrations",
          source: { schema: "app_migrations", table: "custom_journal" },
        };
        const generic: MigrationsInput = input;
        expect(generic).toEqual(input);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "runMigrations propagates source.table, hashes the directory, and keeps options out of attributes",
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
          source: { table: "my_journal" },
        });
        const run = yield* runMigrations({
          input,
          stamped: {},
          withExecutor: (apply) => apply(makeSqliteExecutor(db)),
        });
        expect(run.resolved).toEqual({
          dir,
          table: "__alchemy_migrations",
          source: { table: "my_journal" },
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
        expect("source" in attrs).toBe(false);
        const stamped = stampedOf(attrs);
        expect(stamped).toEqual({ table: "__alchemy_migrations" });
        expect("source" in stamped).toBe(false);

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
