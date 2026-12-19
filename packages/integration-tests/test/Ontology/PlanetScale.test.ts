import * as Planetscale from "@alchemy.run/planetscale";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { MysqlClient } from "@effect/sql-mysql2";
import { PgClient } from "@effect/sql-pg";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { SqlClient } from "effect/sql/SqlClient";
import { runCases } from "./relational.ts";

const { test } = Test.make({ providers: Planetscale.providers() });

// A just-made role or password takes a moment to be let in.
const ready = Effect.gen(function* () {
  const sql = yield* SqlClient;
  yield* sql`SELECT 1`;
}).pipe(Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 20 }));

// A database takes minutes to make, and bills while it stands.
test.provider.skipIf(!!process.env.FAST)(
  "PlanetScale Postgres answers every store case as the in-memory store does",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { origin } = yield* stack.deploy(
        Effect.gen(function* () {
          const database = yield* Planetscale.PostgresDatabase("OntologyPostgres", {
            region: { slug: "us-east" },
            clusterSize: "PS_10",
          });
          const branch = yield* Planetscale.PostgresBranch("OntologyPostgresBranch", { database });
          return yield* Planetscale.PostgresRole("OntologyPostgresRole", {
            database,
            branch,
            inheritedRoles: ["postgres"],
          });
        }),
      );
      const failed = yield* Effect.andThen(ready, runCases).pipe(
        Effect.provide(
          PgClient.layer({
            host: origin.host,
            port: origin.port,
            database: origin.database,
            username: origin.user,
            password: origin.password,
            ssl: true,
            maxConnections: 2,
          }),
        ),
      );
      expect(failed).toEqual([]);
      yield* stack.destroy();
    }),
  { tags: ["provider:planetscale", "provider:planetscale:postgres", "live"], timeout: 1_800_000 },
);

test.provider.skipIf(!!process.env.FAST)(
  "PlanetScale MySQL answers every store case as the in-memory store does",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { origin } = yield* stack.deploy(
        Effect.gen(function* () {
          const database = yield* Planetscale.MySQLDatabase("OntologyMySQL", {
            region: { slug: "us-east" },
            clusterSize: "PS_10",
          });
          const branch = yield* Planetscale.MySQLBranch("OntologyMySQLBranch", {
            database,
            parentBranch: "main",
            isProduction: false,
          });
          return yield* Planetscale.MySQLPassword("OntologyMySQLPassword", {
            database,
            branch,
            role: "admin",
          });
        }),
      );
      const failed = yield* Effect.andThen(ready, runCases).pipe(
        Effect.provide(
          MysqlClient.layer({
            host: origin.host,
            port: origin.port,
            database: origin.database,
            username: origin.user,
            password: origin.password,
            maxConnections: 2,
            poolConfig: { ssl: { rejectUnauthorized: true } },
          }),
        ),
      );
      expect(failed).toEqual([]);
      yield* stack.destroy();
    }),
  { tags: ["provider:planetscale", "provider:planetscale:mysql", "live"], timeout: 1_800_000 },
);
