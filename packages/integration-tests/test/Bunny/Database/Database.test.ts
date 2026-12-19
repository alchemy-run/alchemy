import * as Bunny from "@alchemy.run/bunny";
import * as Sql from "@alchemy.run/bunny/Database/Sql";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as database from "@distilled.cloud/bunny/database";
import * as Provider from "alchemy/Provider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Bunny.providers() });

const tags = ["provider:bunny", "provider:bunny:database", "live"];

/** Query a database out-of-band with a five-minute read-only token. */
const sql = (db: { databaseId: string; httpUrl: string }, statement: string) =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const { Token } = yield* database.generateDatabaseTokenV3({
      db_id: db.databaseId,
      Authorization: "read-only",
      ExpiresAt: DateTime.formatIso(now.pipe(DateTime.add({ minutes: 5 }))),
    });
    return yield* Sql.query({ url: db.httpUrl, token: Token }, statement);
  });

const waitUntilGone = (databaseId: string) =>
  database.getDatabaseV3({ db_id: databaseId }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

test.provider(
  "create with migrations, migrate again, update regions, and delete",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bunny-migrations-" });
      yield* fs.writeFileString(
        path.join(dir, "0001_items.sql"),
        "CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL);\nINSERT INTO items (name) VALUES ('first');",
      );

      const app = (replicaRegions?: string[]) =>
        Effect.gen(function* () {
          return yield* Bunny.Database.Database("Db", { migrations: dir, replicaRegions });
        });

      const created = yield* stack.deploy(app());
      expect(created.databaseId).toMatch(/^db_/);
      expect(created.name).toMatch(/^a1-[a-z2-7]{13}$/);
      expect(created.url).toEqual(`libsql://${created.hostname}`);
      expect(created.storageRegion).toEqual("eu-west-1");
      expect(created.primaryRegions).toEqual(["DE"]);
      expect(created.replicaRegions).toEqual([]);
      expect(created.migrationsTable).toEqual("__alchemy_migrations");
      expect(Object.keys(created.migrationsHashes)).toEqual(["0001_items.sql"]);

      const fetched = yield* database.getDatabaseV3({ db_id: created.databaseId });
      expect(fetched.Db.Name).toEqual(created.name);
      expect(fetched.Db.PrimaryRegions).toEqual(["DE"]);

      expect(yield* sql(created, "SELECT name FROM items")).toEqual([{ name: "first" }]);
      expect(yield* sql(created, "SELECT count(*) AS n FROM __alchemy_migrations")).toEqual([
        { n: 1 },
      ]);

      // A second file: only it runs (rerunning 0001 would fail on `items`
      // and insert a second row).
      yield* fs.writeFileString(
        path.join(dir, "0002_tags.sql"),
        "CREATE TABLE tags (id INTEGER PRIMARY KEY);",
      );
      const migrated = yield* stack.deploy(app());
      expect(migrated.databaseId).toEqual(created.databaseId);
      expect(Object.keys(migrated.migrationsHashes).sort()).toEqual([
        "0001_items.sql",
        "0002_tags.sql",
      ]);
      expect(yield* sql(created, "SELECT count(*) AS n FROM __alchemy_migrations")).toEqual([
        { n: 2 },
      ]);
      expect(yield* sql(created, "SELECT count(*) AS n FROM items")).toEqual([{ n: 1 }]);
      expect(yield* sql(created, "SELECT count(*) AS n FROM tags")).toEqual([{ n: 0 }]);

      // An unchanged redeploy plans nothing.
      const plan = yield* stack.plan(app());
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop"]);

      // Replica regions change in place, and the data stays.
      const replicated = yield* stack.deploy(app(["UK"]));
      expect(replicated.databaseId).toEqual(created.databaseId);
      expect(replicated.replicaRegions).toEqual(["UK"]);
      const refetched = yield* database.getDatabaseV3({ db_id: created.databaseId });
      expect(refetched.Db.ReplicasRegions).toEqual(["UK"]);
      expect(refetched.Db.PrimaryRegions).toEqual(["DE"]);
      expect(yield* sql(created, "SELECT count(*) AS n FROM items")).toEqual([{ n: 1 }]);

      yield* stack.destroy();
      expect(yield* waitUntilGone(created.databaseId)).toEqual("gone");
    }).pipe(Effect.scoped),
  { tags, timeout: 120_000 },
);

test.provider(
  "move the primary region in place, replace when the storage region changes",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // No props at all: every default resolves.
      const first = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Database.Database("Regional", {});
        }),
      );
      expect(first.storageRegion).toEqual("eu-west-1");
      expect(first.primaryRegions).toEqual(["DE"]);
      expect(first.migrationsHashes).toEqual({});
      expect(yield* sql(first, "SELECT 1 AS one")).toEqual([{ one: 1 }]);

      const moved = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Database.Database("Regional", { primaryRegions: ["UK"] });
        }),
      );
      expect(moved.databaseId).toEqual(first.databaseId);
      expect(moved.primaryRegions).toEqual(["UK"]);
      const fetched = yield* database.getDatabaseV3({ db_id: first.databaseId });
      expect(fetched.Db.PrimaryRegions).toEqual(["UK"]);

      // The storage region defaults to the primary region's continent on
      // create, and can't change afterwards.
      const second = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Database.Database("Regional", {
            storageRegion: "us-east-1",
            primaryRegions: ["NY"],
          });
        }),
      );
      expect(second.databaseId).not.toEqual(first.databaseId);
      expect(second.storageRegion).toEqual("us-east-1");
      expect(second.primaryRegions).toEqual(["NY"]);
      expect(yield* waitUntilGone(first.databaseId)).toEqual("gone");

      yield* stack.destroy();
      expect(yield* waitUntilGone(second.databaseId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "list returns generated names only, never a 16-letter name the user chose",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // 16 lowercase letters: the shape generated names had before the `a1-`
      // mark, and one a person can type (`customerdatabase`).
      const chosen = `customerdatabase${stack.stage.toLowerCase().replace(/[^a-z]/g, "")}`.slice(
        -16,
      );
      expect(chosen).toMatch(/^[a-z]{16}$/);

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const named = yield* Bunny.Database.Database("Named", { name: chosen });
          const generated = yield* Bunny.Database.Database("Generated", {});
          return { named, generated };
        }),
      );
      expect(deployed.named.name).toEqual(chosen);
      expect(deployed.generated.name).toMatch(/^a1-[a-z2-7]{13}$/);

      const provider = yield* Provider.findProvider(Bunny.Database.Database);
      const listed = (yield* provider.list()).map((db) => db.databaseId);
      expect(listed).toContain(deployed.generated.databaseId);
      expect(listed).not.toContain(deployed.named.databaseId);

      yield* stack.destroy();
      expect(yield* waitUntilGone(deployed.named.databaseId)).toEqual("gone");
      expect(yield* waitUntilGone(deployed.generated.databaseId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
