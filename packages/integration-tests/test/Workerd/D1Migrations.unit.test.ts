import { Database as SqliteDatabase } from "bun:sqlite";
import { hashMigrations } from "@alchemy.run/sql/SqlFile";
import { expect, layer } from "@alchemy.run/test";
import type { WorkerBinding } from "@alchemy.run/workerd";
import { Database, DatabaseProvider } from "@alchemy.run/workerd/D1/Database";
import {
  DatabaseMigrations,
  DatabaseMigrationsProvider,
  type DatabaseMigrationsTarget,
} from "@alchemy.run/workerd/D1/Migrations";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Provider } from "alchemy/Provider";
import { Stack } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate as drizzleMigrate } from "drizzle-orm/bun-sqlite/migrator";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";

type Assert<T extends true> = T;
type D1BindingMigrations = NonNullable<WorkerBinding.D1["migrations"]>;
type _BindingHasSource = Assert<"source" extends keyof D1BindingMigrations ? true : false>;
type _TargetHasSource = Assert<"source" extends keyof DatabaseMigrationsTarget ? true : false>;
type DatabaseMigrationsAttrs = NonNullable<Database["Attributes"]["migrations"]>;
type _AttrsHasSource = Assert<"source" extends keyof DatabaseMigrationsAttrs ? true : false>;

const fixturesDir = new URL("../SQL/Migrations/fixtures/drizzle-v1", import.meta.url).pathname;
const describe = layer(NodeServices.layer);

const startAdminServer = (databases: Map<string, SqliteDatabase>) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      Bun.serve({
        port: 0,
        async fetch(request) {
          if (request.method !== "POST") {
            return Response.json({ ok: false, error: "forbidden" }, { status: 403 });
          }
          const body = (await request.json()) as
            | { database: string; sql: string; params?: ReadonlyArray<unknown> }
            | { database: string; batch: ReadonlyArray<string> };
          const db = databases.get(body.database);
          if (db === undefined) {
            return Response.json(
              { ok: false, error: `unknown database '${body.database}'` },
              { status: 404 },
            );
          }
          try {
            if ("batch" in body) {
              if (body.batch.length > 0) {
                db.run("BEGIN");
                try {
                  for (const statement of body.batch) db.run(statement);
                  db.run("COMMIT");
                } catch (error) {
                  try {
                    db.run("ROLLBACK");
                  } catch {
                    // already rolled back
                  }
                  throw error;
                }
              }
              return Response.json({ ok: true, rows: [] });
            }
            const rows = db.query(body.sql).all(...((body.params ?? []) as never[]));
            return Response.json({ ok: true, rows });
          } catch (error) {
            return Response.json({ ok: false, error: String(error) });
          }
        },
      }),
    ),
    (server) => Effect.sync(() => server.stop(true)),
  );

const journalRows = (db: SqliteDatabase, table: string) =>
  db.query(`SELECT hash, name FROM ${table} ORDER BY id;`).all() as Array<{
    hash: string;
    name: string;
  }>;

describe("Workerd D1 migrations options", (it) => {
  it.effect(
    "DatabaseProvider reconcile carries source in migrations attrs",
    () =>
      Effect.gen(function* () {
        const provider = yield* Provider<Database>("Workerd.D1.Database");
        const attrs = yield* provider.reconcile({
          id: "App",
          fqn: "App",
          instanceId: "0123456789abcdef0123456789abcdef",
          news: {
            name: "app-db",
            migrations: {
              dir: "./migrations",
              table: "custom_table",
              source: { schema: "app_migrations", table: "custom_journal" },
            },
          },
          olds: undefined,
          output: undefined,
          session: { note: () => Effect.void },
          bindings: [],
        });

        expect(attrs).toEqual({
          databaseName: "app-db",
          migrations: {
            dir: "./migrations",
            table: "custom_table",
            source: { schema: "app_migrations", table: "custom_journal" },
          },
        });
      }).pipe(
        Effect.provide(DatabaseProvider()),
        Effect.provideService(Stack, {
          name: "test",
          stage: "test",
          resources: {},
          bindings: {},
          actions: {},
        }),
        Effect.provideService(Stage, "test"),
      ),
    { tags: ["unit", "provider:workerd", "local"] },
  );

  it.effect(
    "DatabaseMigrationsProvider reconcile propagates source.table to runMigrations",
    () =>
      Effect.gen(function* () {
        const db = new SqliteDatabase(":memory:");
        yield* Effect.sync(() =>
          drizzleMigrate(drizzle({ client: db }), {
            migrationsFolder: fixturesDir,
            migrationsTable: "my_journal",
          }),
        );
        const journal = journalRows(db, "my_journal");
        db.run("INSERT INTO users (id, name) VALUES (1, 'existing');");
        const server = yield* startAdminServer(new Map([["app-db", db]]));
        const provider = yield* Provider<DatabaseMigrations>("Workerd.D1.Migrations");
        const attrs = yield* provider.reconcile({
          id: "AppMigrations",
          fqn: "AppMigrations",
          instanceId: "0123456789abcdef0123456789abcdef",
          news: {
            url: server.url.toString(),
            token: Redacted.make("test-token"),
            databases: [
              {
                database: "app-db",
                dir: fixturesDir,
                table: "__alchemy_migrations",
                source: { table: "my_journal" },
              },
            ],
          },
          olds: undefined,
          output: undefined,
          session: { note: () => Effect.void },
          bindings: [],
        } as never);

        expect(attrs.databases["app-db"]).toEqual({
          migrationsDir: fixturesDir,
          migrationsTable: "__alchemy_migrations",
          migrationsHashes: yield* hashMigrations(fixturesDir),
        });
        const ours = journalRows(db, "__alchemy_migrations");
        expect(ours.map((row) => row.name)).toEqual(journal.map((row) => row.name));
        expect(ours.map((row) => row.hash)).toEqual(journal.map((row) => row.hash));
        expect(journalRows(db, "my_journal")).toEqual(journal);
        expect(db.query("SELECT id, name FROM users;").all()).toEqual([
          { id: 1, name: "existing" },
        ]);
      }).pipe(
        Effect.scoped,
        Effect.provide(DatabaseMigrationsProvider()),
        Effect.provide(NodeServices.layer),
      ),
    { tags: ["unit", "provider:workerd", "local"] },
  );

  it.effect(
    "DatabaseMigrationsProvider reconcile propagates source.schema so SQLite rejects it",
    () =>
      Effect.gen(function* () {
        const db = new SqliteDatabase(":memory:");
        yield* Effect.sync(() =>
          drizzleMigrate(drizzle({ client: db }), {
            migrationsFolder: fixturesDir,
            migrationsTable: "my_journal",
          }),
        );
        const journal = journalRows(db, "my_journal");
        const server = yield* startAdminServer(new Map([["app-db", db]]));
        const provider = yield* Provider<DatabaseMigrations>("Workerd.D1.Migrations");
        const result = yield* Effect.result(
          provider.reconcile({
            id: "AppMigrations",
            fqn: "AppMigrations",
            instanceId: "0123456789abcdef0123456789abcdef",
            news: {
              url: server.url.toString(),
              token: Redacted.make("test-token"),
              databases: [
                {
                  database: "app-db",
                  dir: fixturesDir,
                  table: "__alchemy_migrations",
                  source: { tool: "drizzle", schema: "app_migrations", table: "my_journal" },
                },
              ],
            },
            olds: undefined,
            output: undefined,
            session: { note: () => Effect.void },
            bindings: [],
          } as never),
        );

        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("MigrationError");
          expect(result.failure.message).toContain("source.schema");
        }
        expect(
          db
            .query(
              "SELECT name FROM sqlite_master WHERE type = 'table' AND name = '__alchemy_migrations';",
            )
            .all(),
        ).toEqual([]);
        expect(journalRows(db, "my_journal")).toEqual(journal);
      }).pipe(
        Effect.scoped,
        Effect.provide(DatabaseMigrationsProvider()),
        Effect.provide(NodeServices.layer),
      ),
    { tags: ["unit", "provider:workerd", "local"] },
  );

  it.effect(
    "DatabaseMigrationsProvider diff propagates source options to plan validation",
    () =>
      Effect.gen(function* () {
        const hashes = yield* hashMigrations(fixturesDir);
        const provider = yield* Provider<DatabaseMigrations>("Workerd.D1.Migrations");
        for (const blank of [
          { source: { tool: "drizzle", schema: "" } },
          { source: { tool: "drizzle", table: "   " } },
          { source: { schema: "" } },
          { source: { table: "   " } },
        ] as const) {
          const news = {
            url: "http://127.0.0.1:1",
            token: Redacted.make("test-token"),
            databases: [
              {
                database: "app-db",
                dir: fixturesDir,
                table: "__alchemy_migrations",
                ...blank,
              },
            ],
          };
          const result = yield* Effect.result(
            provider.diff!({
              id: "AppMigrations",
              fqn: "AppMigrations",
              instanceId: "0123456789abcdef0123456789abcdef",
              olds: news,
              news,
              output: {
                databases: {
                  "app-db": {
                    migrationsDir: fixturesDir,
                    migrationsTable: "__alchemy_migrations",
                    migrationsHashes: hashes,
                  },
                },
              },
              oldBindings: [],
              newBindings: [],
            } as never),
          );
          expect(Result.isFailure(result)).toBe(true);
          if (Result.isFailure(result)) {
            expect(result.failure._tag).toBe("MigrationError");
          }
        }
      }).pipe(Effect.provide(DatabaseMigrationsProvider()), Effect.provide(NodeServices.layer)),
    { tags: ["unit", "provider:workerd", "local"] },
  );

  it.effect(
    "DatabaseMigrationsProvider reconcile rejects a blank source before probing the database",
    () =>
      Effect.gen(function* () {
        const provider = yield* Provider<DatabaseMigrations>("Workerd.D1.Migrations");
        const result = yield* Effect.result(
          provider.reconcile({
            id: "AppMigrations",
            fqn: "AppMigrations",
            instanceId: "0123456789abcdef0123456789abcdef",
            news: {
              url: "http://127.0.0.1:1",
              token: Redacted.make("test-token"),
              databases: [
                {
                  database: "app-db",
                  dir: fixturesDir,
                  table: "__alchemy_migrations",
                  source: { table: "   " },
                },
              ],
            },
            olds: undefined,
            output: undefined,
            session: { note: () => Effect.void },
            bindings: [],
          } as never),
        );

        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("MigrationError");
          expect(result.failure.message).toContain("source.table");
        }
      }).pipe(Effect.provide(DatabaseMigrationsProvider()), Effect.provide(NodeServices.layer)),
    { tags: ["unit", "provider:workerd", "local"] },
  );
});
