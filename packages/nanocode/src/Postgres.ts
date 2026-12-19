import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import { Board, Sql } from "nanocode-ts/postgres";
import { postgresStorage } from "./internal/postgresGates.ts";
import { Storage, failure } from "./Runtime.ts";

const connect = (url: string, options?: Sql.Options) =>
  Effect.acquireRelease(Effect.try({ try: () => Sql.open(url, options), catch: failure }), (sql) =>
    Effect.promise(() => sql.close()),
  );

const compile = Effect.fn(function* (asset: string) {
  const fs = yield* FileSystem.FileSystem;
  const bytes = yield* fs
    .readFile(fileURLToPath(import.meta.resolve("nanocode-ts/" + asset)))
    .pipe(Effect.mapError(failure));
  return yield* Effect.tryPromise({ try: () => WebAssembly.compile(bytes), catch: failure });
});

/** A PostgreSQL-backed Board and its connection pool, closed with the Effect scope. */
export const open = (
  url: string,
  options: Omit<Board.Options, "sql" | "module"> & { readonly postgres?: Sql.Options },
) =>
  Effect.gen(function* () {
    const { postgres, ...boardOptions } = options;
    const sql = yield* connect(url, postgres);
    const module = yield* compile("nanocode_board.wasm");
    const board = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: () => Board.open({ ...boardOptions, sql, module }),
        catch: failure,
      }),
      (board) => Effect.promise(() => board.close()),
    );
    return { board, wake: Sql.wake(sql) };
  });

/** Start a worker pool that stops before its enclosing scope closes. */
export const pool = (
  board: Board.Board,
  options: Board.PoolOptions,
): Effect.Effect<Board.Pool, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => Board.pool(board, options)),
    (pool) => Effect.promise(() => pool.stop()),
  );

/**
 * Store native session gates on PostgreSQL from Node.js. Use with Nanocode.open.
 * Each HarnessLive instance takes exclusive ownership of the chosen schema.
 *
 * @layer
 * @provides Nanocode.Storage
 * @peer postgres
 */
export const PostgresStorage = (url: string, options?: Sql.Options) =>
  Layer.effect(
    Storage,
    Effect.gen(function* () {
      if (process.versions.bun)
        return yield* failure(new Error("PostgreSQL session storage requires Node.js"));
      const sql = yield* connect(url, options);
      const storage = yield* Effect.tryPromise({ try: () => postgresStorage(sql), catch: failure });
      const module = yield* compile("nanocode_wasm.wasm");
      return { module: () => module, ...storage };
    }),
  );
