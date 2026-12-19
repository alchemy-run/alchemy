import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { Sql } from "nanocode-ts/node";
import { Storage, failure } from "../Runtime.ts";

const compile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const bytes = yield* fs
    .readFile(fileURLToPath(import.meta.resolve("nanocode-ts/nanocode_wasm.wasm")))
    .pipe(Effect.mapError(failure));
  return yield* Effect.tryPromise({ try: () => WebAssembly.compile(bytes), catch: failure });
});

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
      const module = yield* compile;
      const sql = yield* Effect.acquireRelease(
        Effect.try({ try: () => Sql.open(path), catch: failure }),
        (db) => Effect.sync(() => db.close()),
      );
      return { module: () => module, sql: { ...sql, sole_writer: true } };
    }),
  );
