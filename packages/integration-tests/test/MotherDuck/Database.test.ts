import * as MotherDuck from "@alchemy.run/motherduck";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as SDK from "@distilled.cloud/motherduck";
import { adopt, OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";

const { test } = Test.make({ providers: MotherDuck.providers() });

const tags = ["provider:motherduck", "provider:motherduck:database", "live"];

/** Read-only SQL in a database, with the first column of each row. */
const column = (database: string, sql: string) =>
  SDK.Mcp.query({ database, sql }).pipe(Effect.map(({ rows }) => rows.map(([value]) => value)));

const tables = (database: string) =>
  column(
    database,
    "select table_name from information_schema.tables where table_catalog = current_database() order by table_name",
  );

const applied = (database: string, table = "__alchemy_migrations") =>
  column(database, `select name from "${table}" order by name`);

const exists = (name: string) =>
  SDK.Mcp.listDatabases({ keywords: name, limit: 100 }).pipe(
    Effect.map(({ databases }) => databases.some((database) => database.alias === name)),
  );

test.provider(
  "a database applies migrations once, in transactions, and is dropped with its stack",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "motherduck-migrations-" });
      yield* fs.writeFileString(
        path.join(dir, "0001_users.sql"),
        "CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT);",
      );

      const program = (props: MotherDuck.DatabaseProps = {}) =>
        MotherDuck.Database("Db", { migrations: dir, snapshotRetentionDays: 3, ...props });

      // Create, and apply the one migration.
      const db = yield* stack.deploy(program());
      expect(db.url).toBe(`md:${db.name}`);
      expect(db.transient).toBe(false);
      expect(db.snapshotRetentionDays).toBe(3);
      expect(db.migrationsTable).toBe("__alchemy_migrations");
      expect(Object.keys(db.migrationsHashes)).toEqual(["0001_users.sql"]);
      expect(yield* exists(db.name)).toBe(true);
      expect(yield* tables(db.name)).toEqual(["__alchemy_migrations", "users"]);
      expect(yield* applied(db.name)).toEqual(["0001_users.sql"]);
      expect(
        yield* column(
          db.name,
          `select datepart('day', historical_snapshot_retention)::integer from md_information_schema.databases where name = '${db.name}'`,
        ),
      ).toEqual([3]);

      // A row the first migration would lose if it ran again.
      yield* SDK.Mcp.queryRw({
        database: db.name,
        sql: "INSERT INTO users VALUES (1, 'ada@example.com')",
      });

      // Unchanged files plan no change.
      expect((yield* stack.plan(program())).resources.Db?.action).toBe("noop");

      // A second file: only it runs. Retention changes in place.
      yield* fs.writeFileString(
        path.join(dir, "0002_tags.sql"),
        "CREATE TABLE tags (id INTEGER PRIMARY KEY);\nALTER TABLE users ADD COLUMN name TEXT;",
      );
      const second = yield* stack.deploy(program({ snapshotRetentionDays: 1 }));
      expect(second.id).toBe(db.id);
      expect(second.snapshotRetentionDays).toBe(1);
      expect(Object.keys(second.migrationsHashes).sort()).toEqual([
        "0001_users.sql",
        "0002_tags.sql",
      ]);
      expect(yield* tables(db.name)).toEqual(["__alchemy_migrations", "tags", "users"]);
      expect(yield* applied(db.name)).toEqual(["0001_users.sql", "0002_tags.sql"]);
      expect(yield* column(db.name, "select email from users")).toEqual(["ada@example.com"]);
      expect((yield* stack.plan(program({ snapshotRetentionDays: 1 }))).resources.Db?.action).toBe(
        "noop",
      );

      // A file that fails rolls back whole: DDL is transactional.
      yield* fs.writeFileString(
        path.join(dir, "0003_broken.sql"),
        "CREATE TABLE broken (id INTEGER);\nINSERT INTO does_not_exist VALUES (1);",
      );
      const failed = yield* stack.deploy(program({ snapshotRetentionDays: 1 })).pipe(Effect.result);
      expect(Result.isFailure(failed)).toBe(true);
      if (Result.isFailure(failed)) expect(String(failed.failure)).toContain("does_not_exist");
      expect(yield* tables(db.name)).toEqual(["__alchemy_migrations", "tags", "users"]);
      expect(yield* applied(db.name)).toEqual(["0001_users.sql", "0002_tags.sql"]);

      // Fixed, it applies.
      yield* fs.writeFileString(
        path.join(dir, "0003_broken.sql"),
        "CREATE TABLE fixed (id INTEGER);",
      );
      yield* stack.deploy(program({ snapshotRetentionDays: 1 }));
      expect(yield* applied(db.name)).toEqual([
        "0001_users.sql",
        "0002_tags.sql",
        "0003_broken.sql",
      ]);

      // An edited applied file fails the deploy.
      yield* fs.writeFileString(
        path.join(dir, "0001_users.sql"),
        "CREATE TABLE users (id INTEGER PRIMARY KEY);",
      );
      const rewritten = yield* stack
        .deploy(program({ snapshotRetentionDays: 1 }))
        .pipe(Effect.flip);
      expect(String(rewritten)).toContain("0001_users.sql");

      yield* stack.destroy();
      expect(yield* exists(db.name)).toBe(false);
    }).pipe(Effect.scoped),
  { tags, timeout: 120_000 },
);

test.provider(
  "a database under a chosen name is taken over only with adopt, and transient replaces it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      // The test is about a pinned name, so it is derived from the stage.
      const name = `alchemy_test_${(yield* Stage).toLowerCase().replaceAll(/[^a-z0-9_]/g, "_")}_adopt`;
      yield* SDK.Mcp.queryRw({ sql: `CREATE DATABASE IF NOT EXISTS "${name}"` });

      const program = (allow: boolean, props: MotherDuck.DatabaseProps = {}) =>
        MotherDuck.Database("Db", { name, ...props }).pipe(adopt(allow));

      const refused = yield* stack.deploy(program(false)).pipe(Effect.result);
      expect(Result.isFailure(refused)).toBe(true);
      if (Result.isFailure(refused)) expect(refused.failure).toBeInstanceOf(OwnedBySomeoneElse);

      const adopted = yield* stack.deploy(program(true));
      expect(adopted.name).toBe(name);
      expect(adopted.transient).toBe(false);

      // Once adopted, later deploys need no adopt flag.
      expect((yield* stack.plan(program(false))).resources.Db?.action).toBe("noop");

      // `transient` cannot be altered: the database is dropped and created again.
      const transient = yield* stack.deploy(program(false, { transient: true }));
      expect(transient.name).toBe(name);
      expect(transient.transient).toBe(true);
      expect(transient.id).not.toBe(adopted.id);

      yield* stack.destroy();
      expect(yield* exists(name)).toBe(false);
    }),
  { tags, timeout: 120_000 },
);
