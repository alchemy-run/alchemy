import { Database } from "bun:sqlite";
import { applyMigrations } from "@alchemy.run/sql/Migrations";
import { expect, layer } from "@alchemy.run/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate as drizzleMigrate } from "drizzle-orm/bun-sqlite/migrator";
import * as Effect from "effect/Effect";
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
