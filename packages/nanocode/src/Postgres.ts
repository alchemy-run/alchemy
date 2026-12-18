import { readFile } from "node:fs/promises";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import { Board, Sql } from "nanocode-ts/postgres";
import { failure } from "./Runtime.ts";

/** A PostgreSQL-backed Board and its connection pool, closed with the Effect scope. */
export const open = (
  url: string,
  options: Omit<Board.Options, "sql" | "module"> & { readonly postgres?: Sql.Options },
) =>
  Effect.gen(function* () {
    const { postgres, ...boardOptions } = options;
    const sql = yield* Effect.acquireRelease(
      Effect.try({ try: () => Sql.open(url, postgres), catch: failure }),
      (host) => Effect.promise(() => host.close()),
    );
    const module = yield* Effect.tryPromise({
      try: async () =>
        WebAssembly.compile(
          await readFile(new URL(import.meta.resolve("nanocode-ts/nanocode_board.wasm"))),
        ),
      catch: failure,
    });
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
