import { readFile } from "node:fs/promises";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Sql } from "nanocode-ts/node";
import { Storage, failure } from "../Runtime.ts";

const compile = async () =>
  WebAssembly.compile(
    await readFile(new URL(import.meta.resolve("nanocode-ts/nanocode_wasm.wasm"))),
  );

/**
 * Keep sessions in a SQLite file owned by one Node process. Pass `:memory:` for tests.
 *
 * **Example:** Store sessions across restarts
 * ```ts
 * const Live = Nanocode.HarnessLive.pipe(Layer.provide(SqliteStorage("./agents.sqlite")))
 * ```
 *
 * @layer
 * @provides Nanocode.Storage
 */
export const SqliteStorage = (path: string) =>
  Layer.effect(
    Storage,
    Effect.gen(function* () {
      const module = yield* Effect.tryPromise({ try: compile, catch: failure });
      const sql = yield* Effect.acquireRelease(
        Effect.try({ try: () => Sql.open(path), catch: failure }),
        (db) => Effect.sync(() => db.close()),
      );
      return { module: () => module, sql: Effect.succeed({ ...sql, sole_writer: true }) };
    }),
  );
