import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Sql } from "nanocode-ts/node";
import { compileWasm } from "../internal/wasm.ts";
import { Storage, failure } from "../Runtime.ts";

/**
 * Keep sessions in a SQLite file owned by one Node process. Pass `:memory:` for tests.
 *
 * ### Storing sessions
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
      const module = yield* Effect.tryPromise({ try: compileWasm, catch: failure });
      const sql = yield* Effect.acquireRelease(
        Effect.try({ try: () => Sql.open(path), catch: failure }),
        (db) => Effect.sync(() => db.close()),
      );
      return { module: () => module, sql: { ...sql, sole_writer: true } };
    }),
  );
