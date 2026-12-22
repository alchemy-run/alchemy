import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, test } from "@alchemy.run/test";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { SqlClient } from "effect/sql/SqlClient";

const url = process.env.NANOCODE_POSTGRES_URL;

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
const database = Effect.provide(PgClient.layer({ url: Redacted.make(url ?? "") }));

describe("Nanocode PostgreSQL", { tags: ["local", "provider:nanocode"] }, () => {
  test.effect.skipIf(!url)(
    "native PostgreSQL gates survive a Node restart and fence competing writers",
    () =>
      Effect.gen(function* () {
        const schema = yield* scratchSchema;
        const id = crypto.randomUUID();
        const script = fileURLToPath(new URL("./fixtures/PostgresSession.ts", import.meta.url));
        for (const phase of ["first", "second"])
          yield* Effect.promise(() =>
            promisify(execFile)("node", [script, id, phase, schema], { timeout: 10000 }),
          );
      }).pipe(Effect.scoped, database),
    { timeout: 25000 },
  );

  test.effect.skipIf(!url)(
    "PostgreSQL resumes a harness and rejects stale session deletion",
    () =>
      Effect.gen(function* () {
        const schema = yield* scratchSchema;
        const script = fileURLToPath(new URL("./fixtures/PostgresHarness.ts", import.meta.url));
        yield* Effect.promise(() =>
          promisify(execFile)("node", [script, schema], { timeout: 20000 }),
        );
      }).pipe(Effect.scoped, database),
    { timeout: 25000 },
  );

  test.effect.skipIf(!url)(
    "a PostgreSQL Effect Cluster alarm finishes an interrupted Nanocode turn exactly once",
    () =>
      Effect.gen(function* () {
        const schema = yield* scratchSchema;
        const script = fileURLToPath(new URL("./fixtures/ClusterFailover.ts", import.meta.url));
        yield* Effect.promise(() =>
          promisify(execFile)("node", [script, schema], { timeout: 60000 }),
        );
      }).pipe(Effect.scoped, database),
    { timeout: 75000 },
  );
});
