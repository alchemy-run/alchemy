import { readFile } from "node:fs/promises";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import { Board, Sql } from "nanocode-ts/postgres";
import { postgresGates } from "./internal/postgresGates.ts";
import { Storage, failure } from "./Runtime.ts";

const connect = (url: string, options?: Sql.Options) =>
  Effect.acquireRelease(Effect.try({ try: () => Sql.open(url, options), catch: failure }), (sql) =>
    Effect.promise(() => sql.close()),
  );

const compile = (asset: string) =>
  Effect.tryPromise({
    try: async () =>
      WebAssembly.compile(await readFile(new URL(import.meta.resolve("nanocode-ts/" + asset)))),
    catch: failure,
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
 * HarnessLive requires a single-writer SQLite database.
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
      const gates = yield* Effect.tryPromise({ try: () => postgresGates(sql), catch: failure });
      const module = yield* compile("nanocode_wasm.wasm");
      return { module: () => module, sql: { ...sql, dialect: "postgres" as const }, gates };
    }),
  );
