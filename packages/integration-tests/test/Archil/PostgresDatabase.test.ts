import * as Archil from "@alchemy.run/archil";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as archil from "@distilled.cloud/archil";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import pg from "pg";
import { expectFound } from "./lookup.ts";

const { test } = Test.make({ providers: Archil.providers() });

const tags = ["provider:archil", "provider:archil:postgres", "live"];

const observe = (instanceId: string) =>
  archil.getAppInstance({ instance_id: instanceId }).pipe(
    Effect.map(({ data }) => data),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

/** Run a query out-of-band over the database's connection string. */
const query = (connectionString: Redacted.Redacted<string>, sql: string) =>
  Effect.acquireUseRelease(
    Effect.tryPromise(async () => {
      const client = new pg.Client(Redacted.value(connectionString));
      await client.connect();
      return client;
    }),
    (client) => Effect.tryPromise(() => client.query(sql).then((result) => result.rows)),
    (client) => Effect.promise(() => client.end()),
  );

test.provider(
  "database is created, reachable over TLS, looked up, and deleted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const db = yield* stack.deploy(Archil.PostgresDatabase("Db", {}));
      expect(db.instanceId).toMatch(/^app-/);
      expect(db.port).toBe(443);
      expect(Redacted.value(db.connectionString)).toContain(`@${db.host}:443/`);
      expect((yield* observe(db.instanceId))?.app).toBe("postgres");
      expect(yield* query(db.connectionString, "SELECT 1 AS one")).toEqual([{ one: 1 }]);
      yield* expectFound(Archil.PostgresDatabase.lookup({ name: db.name }), db);

      // An unchanged redeploy plans nothing.
      const plan = yield* stack.plan(Archil.PostgresDatabase("Db", {}));
      expect(
        Object.values(plan.resources).filter((r: { action: string }) => r.action !== "noop"),
      ).toEqual([]);

      yield* stack.destroy();
      expect(yield* observe(db.instanceId)).toBeUndefined();
    }),
  { tags, timeout: 180_000 },
);

test.provider(
  "migrations apply on create and only new files apply on redeploy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "archil-postgres-migrations-" });
      yield* fs.writeFileString(
        path.join(dir, "0001_users.sql"),
        "CREATE TABLE users (id serial PRIMARY KEY, name text);",
      );
      const app = Archil.PostgresDatabase("Db", { migrations: dir });

      const db = yield* stack.deploy(app);
      expect(Object.keys(db.migrationsHashes)).toEqual(["0001_users.sql"]);
      expect(
        yield* query(db.connectionString, "SELECT count(*)::int AS n FROM __alchemy_migrations"),
      ).toEqual([{ n: 1 }]);
      expect(
        yield* query(
          db.connectionString,
          "SELECT to_regclass('public.users') IS NOT NULL AS exists",
        ),
      ).toEqual([{ exists: true }]);

      // A second file applies on the next deploy, in place.
      yield* fs.writeFileString(
        path.join(dir, "0002_posts.sql"),
        "CREATE TABLE posts (id serial PRIMARY KEY, user_id int REFERENCES users(id));",
      );
      const updated = yield* stack.deploy(app);
      expect(updated.instanceId).toBe(db.instanceId);
      expect(
        yield* query(db.connectionString, "SELECT count(*)::int AS n FROM __alchemy_migrations"),
      ).toEqual([{ n: 2 }]);

      // Nothing pending: the plan is a no-op.
      const plan = yield* stack.plan(app);
      expect(
        Object.values(plan.resources).filter((r: { action: string }) => r.action !== "noop"),
      ).toEqual([]);

      yield* stack.destroy();
      expect(yield* observe(db.instanceId)).toBeUndefined();
    }).pipe(Effect.scoped),
  { tags, timeout: 240_000 },
);

test.provider(
  "renaming a database replaces it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const stage = yield* Stage;
      const first = yield* stack.deploy(
        Archil.PostgresDatabase("Named", { name: `alchemy-${stage}-pg-a` }),
      );
      expect(first.name).toBe(`alchemy-${stage}-pg-a`);
      const second = yield* stack.deploy(
        Archil.PostgresDatabase("Named", { name: `alchemy-${stage}-pg-b` }),
      );
      expect(second.instanceId).not.toBe(first.instanceId);
      expect(second.name).toBe(`alchemy-${stage}-pg-b`);
      expect(yield* observe(first.instanceId)).toBeUndefined();
      yield* stack.destroy();
      expect(yield* observe(second.instanceId)).toBeUndefined();
    }),
  { tags, timeout: 180_000 },
);
