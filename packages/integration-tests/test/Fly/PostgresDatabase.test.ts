import * as Fly from "@alchemy.run/fly";
import { expect, describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as machines from "@distilled.cloud/fly-io/machines";
import { adopt } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";
import { flyApi } from "./limit.ts";
import { expectFound } from "./lookup.ts";
import { waitUntilClusterGone } from "./postgres.ts";

const { test } = Test.make({ limit: flyApi, providers: Fly.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

describe.concurrent("PostgresDatabase", () => {
  test.provider(
    "create, lookup, list, adopt, replace, query out of band, guard fly-db, and destroy",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const baseProgram = Effect.gen(function* () {
          const cluster = yield* Fly.Postgres("Cluster", {
            region: "iad",
            plan: "dev-256",
            pgMajorVersion: 18,
          });
          const appDb = yield* Fly.PostgresDatabase("AppDb", {
            cluster,
          });
          return { cluster, appDb };
        });

        const created = yield* stack.deploy(baseProgram);
        expect(created.appDb.clusterId).toEqual(created.cluster.clusterId);
        expect(created.appDb.name.length).toBeGreaterThan(0);

        yield* expectFound(
          Fly.PostgresDatabase.lookup({
            clusterId: created.cluster.clusterId,
            name: created.appDb.name,
          }),
          created.appDb,
        );

        const liveDbs = yield* machines.listPostgresDatabases({
          postgres_cluster_id: created.cluster.clusterId,
        });
        expect((liveDbs.data ?? []).map((row) => row.name)).toContain(created.appDb.name);

        const noopPlan = yield* stack.plan(baseProgram);
        expect(noopPlan.resources["AppDb"]?.action).toEqual("noop");

        const provider = yield* Provider.findProvider(Fly.PostgresDatabase);
        const listed = yield* provider.list();
        expect(
          listed.find(
            (row) => row.clusterId === created.cluster.clusterId && row.name === created.appDb.name,
          ),
        ).toBeDefined();

        // Verify the created database accepts read-only queries and rejects DDL out of band.
        const defaultRes = yield* machines.postgresDatabasesQuery({
          postgres_cluster_id: created.cluster.clusterId,
          database_name: "fly-db",
          sql: "SELECT 1 AS ok",
        });
        expect(defaultRes.rows).toEqual([[1]]);
        const appDbRes = yield* machines.postgresDatabasesQuery({
          postgres_cluster_id: created.cluster.clusterId,
          database_name: created.appDb.name,
          sql: "SELECT current_database() AS db",
        });
        expect(appDbRes.rows).toEqual([[created.appDb.name]]);
        const ddlError = yield* machines
          .postgresDatabasesQuery({
            postgres_cluster_id: created.cluster.clusterId,
            database_name: created.appDb.name,
            sql: "CREATE TABLE should_fail (id int)",
          })
          .pipe(Effect.flip);
        expect(ddlError._tag).toEqual("UnprocessableEntity");

        // Refuses built-in fly-db management.
        const systemErr = yield* stack
          .deploy(
            Effect.gen(function* () {
              const cluster = yield* Fly.Postgres("Cluster", {
                region: "iad",
                plan: "dev-256",
                pgMajorVersion: 18,
              });
              const appDb = yield* Fly.PostgresDatabase("AppDb", { cluster });
              const sysDb = yield* Fly.PostgresDatabase("SysDb", {
                cluster,
                name: "fly-db",
              });
              return { cluster, appDb, sysDb };
            }),
          )
          .pipe(Effect.flip);
        expect(systemErr._tag).toEqual("Fly.PostgresSystemDatabaseError");

        // Out-of-band named database is refused as Unowned until adopted.
        const manualName = "adopted_db";
        yield* machines.createPostgresDatabase({
          postgres_cluster_id: created.cluster.clusterId,
          name: manualName,
        });
        const adoptProgram = Effect.gen(function* () {
          const cluster = yield* Fly.Postgres("Cluster", {
            region: "iad",
            plan: "dev-256",
            pgMajorVersion: 18,
          });
          const appDb = yield* Fly.PostgresDatabase("AppDb", { cluster });
          const adopted = yield* Fly.PostgresDatabase("AdoptedDb", {
            cluster,
            name: manualName,
          });
          return { cluster, appDb, adopted };
        });
        const unownedErr = yield* stack.deploy(adoptProgram).pipe(Effect.flip);
        expect(unownedErr._tag).toEqual("OwnedBySomeoneElse");
        const adopted = yield* stack.deploy(adoptProgram).pipe(adopt(true));
        expect(adopted.adopted.name).toEqual(manualName);

        // Renaming a managed database replaces it and deletes the old database.
        const renamedName = "renamed_db";
        const renameProgram = Effect.gen(function* () {
          const cluster = yield* Fly.Postgres("Cluster", {
            region: "iad",
            plan: "dev-256",
            pgMajorVersion: 18,
          });
          const appDb = yield* Fly.PostgresDatabase("AppDb", { cluster });
          const adoptedDb = yield* Fly.PostgresDatabase("AdoptedDb", {
            cluster,
            name: renamedName,
          });
          return { cluster, appDb, adoptedDb };
        });
        const renamePlan = yield* stack.plan(renameProgram);
        expect(renamePlan.resources["AdoptedDb"]?.action).toEqual("replace");
        const renamed = yield* stack.deploy(renameProgram);
        expect(renamed.adoptedDb.name).toEqual(renamedName);
        const afterRename = yield* machines.listPostgresDatabases({
          postgres_cluster_id: created.cluster.clusterId,
        });
        const afterRenameNames = (afterRename.data ?? []).map((row) => row.name);
        expect(afterRenameNames).toContain(renamedName);
        expect(afterRenameNames).not.toContain(manualName);

        // Remove AppDb while cluster stays alive and verify out-of-band delete.
        yield* stack.deploy(
          Effect.gen(function* () {
            const cluster = yield* Fly.Postgres("Cluster", {
              region: "iad",
              plan: "dev-256",
              pgMajorVersion: 18,
            });
            return { cluster };
          }),
        );
        const afterDrop = yield* machines.listPostgresDatabases({
          postgres_cluster_id: created.cluster.clusterId,
        });
        const remaining = (afterDrop.data ?? []).map((row) => row.name);
        expect(remaining).not.toContain(created.appDb.name);
        expect(remaining).not.toContain(renamedName);
        expect(remaining).toContain("fly-db");

        yield* stack.destroy();
        expect(yield* waitUntilClusterGone(created.cluster.clusterId)).toEqual("gone");
      }).pipe(logLevel),
    { tags: ["provider:fly", "provider:fly:postgres", "live"], timeout: 180_000 },
  );
});
