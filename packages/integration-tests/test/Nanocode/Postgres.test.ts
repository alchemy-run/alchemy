import { describe, expect, test } from "@alchemy.run/test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Config from "effect/Config";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Redacted from "effect/Redacted";
import { SqlClient } from "effect/sql/SqlClient";

const gated = !process.env.NANOCODE_POSTGRES_URL;
const databaseUrl = Config.Redacted("NANOCODE_POSTGRES_URL");

/** A schema of the test's own, dropped when the test ends. */
const scratchSchema = Effect.gen(function* () {
  const sql = yield* SqlClient;
  return yield* Effect.acquireRelease(
    Effect.gen(function* () {
      const schema = "test_" + crypto.randomUUID().replaceAll("-", "");
      yield* sql.unsafe(`CREATE SCHEMA "${schema}"`);
      return schema;
    }),
    (schema) => Effect.orDie(sql.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)),
  );
});
const services = Effect.provide(
  Layer.merge(PgClient.layerConfig({ url: databaseUrl }), BunServices.layer),
);

/** Runs a fixture under Node, which the PostgreSQL storage needs, on the same database. */
const node = Effect.fn(function* (fixture: string, args: string[], timeout: Duration.Input) {
  const url = yield* databaseUrl;
  const path = yield* Path.Path;
  const script = yield* path.fromFileUrl(new URL("./fixtures/" + fixture, import.meta.url));
  const child = yield* ChildProcess.make("node", [script, ...args], {
    env: { NANOCODE_POSTGRES_URL: Redacted.value(url) },
    extendEnv: true,
    stdout: "inherit",
    stderr: "inherit",
  });
  expect(yield* child.exitCode.pipe(Effect.timeout(timeout))).toBe(0);
});

describe("Nanocode PostgreSQL", { tags: ["local", "provider:nanocode"] }, () => {
  test.effect.skipIf(gated)(
    "native PostgreSQL gates survive a Node restart and fence competing writers",
    () =>
      Effect.gen(function* () {
        const schema = yield* scratchSchema;
        const id = crypto.randomUUID();
        for (const phase of ["first", "second"])
          yield* node("PostgresSession.ts", [id, phase, schema], "10 seconds");
      }).pipe(Effect.scoped, services),
    { timeout: 25000 },
  );

  test.effect.skipIf(gated)(
    "PostgreSQL resumes a harness and rejects stale session deletion",
    () =>
      Effect.gen(function* () {
        const schema = yield* scratchSchema;
        // An inbox made before steers were stored: opening a harness adds the column.
        const sql = yield* SqlClient;
        yield* sql.unsafe(
          `CREATE TABLE "${schema}".alchemy_nc_inbox (session TEXT NOT NULL, rowid BIGSERIAL, id TEXT NOT NULL, prompt TEXT, model TEXT, images TEXT, PRIMARY KEY(session,id))`,
        );
        yield* node("PostgresHarness.ts", [schema], "20 seconds");
      }).pipe(Effect.scoped, services),
    { timeout: 25000 },
  );

  test.effect.skipIf(gated)(
    "a PostgreSQL Effect Cluster alarm finishes an interrupted Nanocode turn exactly once",
    () =>
      Effect.gen(function* () {
        const schema = yield* scratchSchema;
        yield* node("ClusterFailover.ts", [schema], "60 seconds");
      }).pipe(Effect.scoped, services),
    { timeout: 75000 },
  );
});
