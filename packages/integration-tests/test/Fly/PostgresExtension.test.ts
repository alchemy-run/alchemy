import * as Fly from "@alchemy.run/fly";
import { expect, describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as machines from "@distilled.cloud/fly-io/machines";
import { adopt } from "alchemy/AdoptPolicy";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";
import { flyApi } from "./limit.ts";
import { expectFound } from "./lookup.ts";
import { waitUntilClusterGone } from "./postgres.ts";

const { test } = Test.make({ limit: flyApi, providers: Fly.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

describe.concurrent("PostgresExtension", () => {
  test.provider(
    "enable in custom database and schema, replace schema with deleteFirst, adopt, guard system extension, and disable",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const makeCluster = () =>
          Fly.Postgres("Cluster", {
            region: "iad",
            plan: "dev-256",
            pgMajorVersion: 18,
            postgis: true,
          });

        const baseProgram = Effect.gen(function* () {
          const clusterRef = makeCluster();
          const cluster = yield* clusterRef;
          const customDb = yield* Fly.PostgresDatabase("ExtDb", {
            cluster: clusterRef,
            name: "ext_db",
          });
          const uuid = yield* Fly.PostgresExtension("UuidOssp", {
            cluster,
            database: customDb.name,
            name: "uuid-ossp",
            schema: "ext_schema",
            createSchema: true,
            forceDisable: true,
          });
          const postgis = yield* Fly.PostgresExtension("Postgis", {
            cluster,
            name: "postgis",
          });
          return { cluster, customDb, uuid, postgis };
        });

        const created = yield* stack.deploy(baseProgram);
        expect(created.uuid.name).toEqual("uuid-ossp");
        expect(created.uuid.database).toEqual("ext_db");
        expect(created.uuid.schema).toEqual("ext_schema");
        expect(created.uuid.version).toEqual(expect.any(String));
        expect(created.uuid.system).toBe(false);
        expect(created.postgis.name).toEqual("postgis");
        expect(created.postgis.database).toEqual("fly-db");
        expect(created.postgis.version).toEqual(expect.any(String));

        yield* expectFound(
          Fly.PostgresExtension.lookup({
            clusterId: created.cluster.clusterId,
            database: "ext_db",
            name: "uuid-ossp",
          }),
          created.uuid,
        );

        const noopPlan = yield* stack.plan(baseProgram);
        expect(noopPlan.resources["UuidOssp"]?.action).toEqual("noop");
        expect(noopPlan.resources["Postgis"]?.action).toEqual("noop");

        // Changing schema must use deleteFirst: true so the extension moves cleanly instead of being dropped.
        const movedSchemaProgram = Effect.gen(function* () {
          const cluster = yield* makeCluster();
          const customDb = yield* Fly.PostgresDatabase("ExtDb", {
            cluster,
            name: "ext_db",
          });
          const uuid = yield* Fly.PostgresExtension("UuidOssp", {
            cluster,
            database: customDb.name,
            name: "uuid-ossp",
            schema: "ext_schema_v2",
            createSchema: true,
            forceDisable: true,
          });
          const postgis = yield* Fly.PostgresExtension("Postgis", {
            cluster,
            name: "postgis",
          });
          return { cluster, customDb, uuid, postgis };
        });
        const movePlan = yield* stack.plan(movedSchemaProgram);
        expect(movePlan.resources["UuidOssp"]?.action).toEqual("replace");
        const moved = yield* stack.deploy(movedSchemaProgram);
        expect(moved.uuid.schema).toEqual("ext_schema_v2");
        const movedLive = yield* machines.listPostgresExtensions({
          postgres_cluster_id: created.cluster.clusterId,
          database_name: "ext_db",
        });
        const movedUuid = (movedLive.data ?? []).find((e) => e.name === "uuid-ossp");
        expect(movedUuid?.installed?.schema).toEqual("ext_schema_v2");

        // Refuses managing a system extension (plpgsql).
        const sysErr = yield* stack
          .deploy(
            Effect.gen(function* () {
              const cluster = yield* makeCluster();
              const customDb = yield* Fly.PostgresDatabase("ExtDb", {
                cluster,
                name: "ext_db",
              });
              const uuid = yield* Fly.PostgresExtension("UuidOssp", {
                cluster,
                database: customDb.name,
                name: "uuid-ossp",
                schema: "ext_schema_v2",
                createSchema: true,
                forceDisable: true,
              });
              const postgis = yield* Fly.PostgresExtension("Postgis", { cluster, name: "postgis" });
              const plpgsql = yield* Fly.PostgresExtension("Plpgsql", { cluster, name: "plpgsql" });
              return { cluster, customDb, uuid, postgis, plpgsql };
            }),
          )
          .pipe(Effect.flip);
        expect(sysErr._tag).toEqual("Fly.PostgresSystemExtensionError");

        // Pre-enabled extension is refused as Unowned until adopted.
        yield* machines.enablePostgresExtension({
          postgres_cluster_id: created.cluster.clusterId,
          database_name: "fly-db",
          name: "pg_trgm",
        });
        const adoptProgram = Effect.gen(function* () {
          const cluster = yield* makeCluster();
          const customDb = yield* Fly.PostgresDatabase("ExtDb", {
            cluster,
            name: "ext_db",
          });
          const uuid = yield* Fly.PostgresExtension("UuidOssp", {
            cluster,
            database: customDb.name,
            name: "uuid-ossp",
            schema: "ext_schema_v2",
            createSchema: true,
            forceDisable: true,
          });
          const postgis = yield* Fly.PostgresExtension("Postgis", { cluster, name: "postgis" });
          const trgm = yield* Fly.PostgresExtension("PgTrgm", { cluster, name: "pg_trgm" });
          return { cluster, customDb, uuid, postgis, trgm };
        });
        const unownedErr = yield* stack.deploy(adoptProgram).pipe(Effect.flip);
        expect(unownedErr._tag).toEqual("OwnedBySomeoneElse");
        const adopted = yield* stack.deploy(adoptProgram).pipe(adopt(true));
        expect(adopted.trgm.name).toEqual("pg_trgm");
        expect(adopted.trgm.version).toEqual(expect.any(String));

        // Disable extensions while cluster stays alive and verify out-of-band disable.
        yield* stack.deploy(
          Effect.gen(function* () {
            const cluster = yield* makeCluster();
            const customDb = yield* Fly.PostgresDatabase("ExtDb", {
              cluster,
              name: "ext_db",
            });
            return { cluster, customDb };
          }),
        );
        const [afterDisableDefault, afterDisableCustom] = yield* Effect.all(
          [
            machines.listPostgresExtensions({
              postgres_cluster_id: created.cluster.clusterId,
              database_name: "fly-db",
            }),
            machines.listPostgresExtensions({
              postgres_cluster_id: created.cluster.clusterId,
              database_name: "ext_db",
            }),
          ],
          { concurrency: 2 },
        );
        for (const extName of ["postgis", "pg_trgm"]) {
          const row = (afterDisableDefault.data ?? []).find((e) => e.name === extName);
          expect(row?.installed).toBeNull();
        }
        const uuidRow = (afterDisableCustom.data ?? []).find((e) => e.name === "uuid-ossp");
        expect(uuidRow?.installed).toBeNull();

        yield* stack.destroy();
        expect(yield* waitUntilClusterGone(created.cluster.clusterId)).toEqual("gone");
      }).pipe(logLevel),
    { tags: ["provider:fly", "provider:fly:postgres", "live"], timeout: 180_000 },
  );
});
