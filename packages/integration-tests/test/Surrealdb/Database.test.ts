import * as Surrealdb from "@alchemy.run/surrealdb";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import { adopt, OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import {
  asOwner,
  cloudWrites,
  databasesOf,
  expectClusterGone,
  options,
  recordedOptions,
} from "./support.ts";

const { test } = Test.make(options);

const tags = ["provider:surrealdb", "provider:surrealdb:database", "live"];

const Cluster = Surrealdb.Cluster("Cluster", { region: "cloudflare-eu" });

const scopeOf = ({ cluster, namespace, name }: Surrealdb.DatabaseRef) => ({
  cluster,
  namespace,
  database: name,
});

/** Tables of a database, and the migration files its history holds, in order. */
const schemaOf = (db: Surrealdb.DatabaseRef, table = "__alchemy_migrations") =>
  asOwner<[{ tables: Record<string, string> }, Array<{ name: string }>]>(
    scopeOf(db),
    `INFO FOR DB; SELECT name FROM ${table} ORDER BY name;`,
  ).pipe(
    Effect.map(([info, applied]) => ({
      tables: Object.keys(info.tables)
        .filter((name) => name !== table)
        .sort(),
      applied: applied.map(({ name }) => name),
    })),
  );

const migrationsDir = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "surrealdb-migrations-" });
  const write = (name: string, surql: string) => fs.writeFileString(path.join(dir, name), surql);
  yield* write("0001_note.surql", "DEFINE TABLE note SCHEMAFULL;");
  return { dir, write };
});

test.provider(
  "create, migrate, and delete a database",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { dir, write } = yield* migrationsDir;
      const app = (withDb: boolean) =>
        Effect.gen(function* () {
          const cluster = yield* Cluster;
          const db = withDb
            ? yield* Surrealdb.Database("Db", { cluster, namespace: "app", migrations: dir })
            : undefined;
          return { cluster, db };
        });

      const { cluster, db } = yield* stack.deploy(app(true));
      expect(db!.endpoint).toBe(cluster.endpoint);
      expect(yield* schemaOf(db!)).toEqual({ tables: ["note"], applied: ["0001_note.surql"] });

      const unchanged = yield* stack.plan(app(true));
      expect(unchanged.resources.Db?.action).toBe("noop");
      expect(unchanged.resources.Cluster?.action).toBe("noop");

      // Only the added file runs: `0001` would fail a second time.
      yield* write("0002_tag.surql", "DEFINE TABLE tag SCHEMAFULL;");
      expect((yield* stack.plan(app(true))).resources.Db?.action).toBe("update");
      const migrated = yield* stack.deploy(app(true));
      expect(migrated.db!.name).toBe(db!.name);
      const applied = { tables: ["note", "tag"], applied: ["0001_note.surql", "0002_tag.surql"] };
      expect(yield* schemaOf(db!)).toEqual(applied);

      // A failing file leaves nothing behind.
      yield* write("0003_broken.surql", "DEFINE TABLE half; THROW 'broken migration';");
      const failed = yield* stack.deploy(app(true)).pipe(Effect.flip);
      expect(String(failed)).toContain("broken migration");
      expect(yield* schemaOf(db!)).toEqual(applied);
      yield* write("0003_broken.surql", "DEFINE TABLE whole;");
      yield* stack.deploy(app(true));
      expect((yield* schemaOf(db!)).tables).toEqual(["note", "tag", "whole"]);

      // Editing an applied file is refused.
      yield* write("0001_note.surql", "DEFINE TABLE note SCHEMALESS;");
      const rewritten = yield* stack.deploy(app(true)).pipe(Effect.flip);
      expect(String(rewritten)).toContain("0001_note.surql");

      // Deleting the database keeps its namespace.
      expect(yield* databasesOf(cluster, "app")).toEqual([db!.name]);
      yield* stack.deploy(app(false));
      expect(yield* databasesOf(cluster, "app")).toEqual([]);

      yield* stack.destroy();
      yield* expectClusterGone(cluster);
      yield* stack.destroy();
    }).pipe(Effect.scoped),
  { tags, timeout: 180_000 },
);

test.provider(
  "a database created elsewhere is refused unless adopted, and a rename replaces it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const cluster = yield* stack.deploy(Cluster);
      const existing = { cluster, namespace: "app", database: "existing" };
      yield* asOwner(existing, "CREATE thing SET kept = true");

      const app = (name: string, allow: boolean) =>
        Effect.gen(function* () {
          return yield* Surrealdb.Database("Db", {
            cluster: yield* Cluster,
            namespace: "app",
            name,
          }).pipe(adopt(allow));
        });

      const refused = yield* stack.deploy(app("existing", false)).pipe(Effect.flip);
      expect(refused).toBeInstanceOf(OwnedBySomeoneElse);

      const adopted = yield* stack.deploy(app("existing", true));
      expect(adopted.name).toBe("existing");
      const [things] = yield* asOwner<[Array<{ kept: boolean }>]>(existing, "SELECT * FROM thing");
      expect(things.map(({ kept }) => kept)).toEqual([true]);

      const replaced = yield* stack.deploy(app("renamed", false));
      expect(replaced.name).toBe("renamed");
      expect(yield* databasesOf(cluster, "app")).toEqual(["renamed"]);

      yield* stack.destroy();
      yield* expectClusterGone(cluster);
    }),
  { tags, timeout: 180_000 },
);

test.provider(
  "two deploys at once create one database and run each migration once",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { dir, write } = yield* migrationsDir;
      yield* write("0002_tag.surql", "DEFINE TABLE tag; CREATE tag:one SET n = 1;");
      const cluster = yield* stack.deploy(Cluster);
      const deployOnce = (name: string) =>
        Core.scratchStack(options, name).deploy(
          Surrealdb.Database("Db", {
            cluster,
            namespace: "app",
            name: "shared",
            migrations: dir,
          }).pipe(adopt(true)),
        );

      const [a, b] = yield* Effect.all(
        [deployOnce("SurrealdbRaceA"), deployOnce("SurrealdbRaceB")],
        { concurrency: "unbounded" },
      );
      expect(a).toEqual(b);
      expect(yield* schemaOf(a)).toEqual({
        tables: ["note", "tag"],
        applied: ["0001_note.surql", "0002_tag.surql"],
      });

      yield* stack.destroy();
      yield* expectClusterGone(cluster);
    }).pipe(Effect.scoped),
  { tags, timeout: 180_000 },
);

test.provider(
  "a database and a user on an existing cluster change nothing in the Cloud API",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { dir, write } = yield* migrationsDir;
      const cluster = yield* stack.deploy(Cluster);
      const consumer = Core.scratchStack(recordedOptions, "SurrealdbCloudReadsOnly");
      const app = (roles: Surrealdb.UserProps["roles"]) =>
        Effect.gen(function* () {
          const db = yield* Surrealdb.Database("Db", {
            cluster: Surrealdb.Cluster.lookup({ name: cluster.name }),
            namespace: "app",
            migrations: dir,
          });
          return yield* Surrealdb.User("App", { database: db, roles });
        });

      cloudWrites.length = 0;
      const user = yield* consumer.deploy(app(["VIEWER"]));
      expect(user.cluster.clusterId).toBe(cluster.clusterId);
      yield* write("0002_tag.surql", "DEFINE TABLE tag;");
      yield* consumer.deploy(app(["EDITOR"]));
      yield* consumer.destroy();
      expect(yield* databasesOf(cluster, "app")).toEqual([]);
      expect(cloudWrites).toEqual([]);

      // The recorder does see a change: a cluster's.
      const other = yield* consumer.deploy(Surrealdb.Cluster("Other", { region: "cloudflare-eu" }));
      expect(cloudWrites.length).toBe(1);
      yield* consumer.destroy();
      yield* expectClusterGone(other);

      yield* stack.destroy();
      yield* expectClusterGone(cluster);
    }).pipe(Effect.scoped),
  { tags, timeout: 180_000 },
);
