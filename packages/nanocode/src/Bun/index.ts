import { Database } from "bun:sqlite";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { Contracts } from "nanocode-ts";
import { Storage, failure } from "../Runtime.ts";

const load = () =>
  Bun.file(Bun.resolveSync("nanocode-ts/nanocode_wasm.wasm", import.meta.dir)).arrayBuffer();

/**
 * Store sessions in a SQLite file owned by one Bun process.
 *
 * ### Storing sessions
 * **Example:** Run in memory
 * ```ts
 * const Live = Nanocode.HarnessLive.pipe(Layer.provide(SqliteStorage(":memory:")))
 * ```
 *
 * @layer
 * @provides Nanocode.Storage
 */
export const SqliteStorage = (path: string) =>
  Layer.effect(
    Storage,
    Effect.gen(function* () {
      const bytes = yield* Effect.tryPromise({ try: load, catch: failure });
      const db = yield* Effect.acquireRelease(
        Effect.try({ try: () => new Database(path), catch: failure }),
        (db) => Effect.sync(() => db.close()),
      );
      const transaction = db.transaction((statements: Contracts.Statement[]) =>
        statements.map(([query, ...args]) => {
          const statement = db.prepare<
            Contracts.SqlValue[],
            (string | number | null | Uint8Array)[]
          >(query);
          try {
            return (
              statement.values(
                ...args.map((a) => (a instanceof ArrayBuffer ? new Uint8Array(a) : a)),
              ) ?? []
            ).map((row) =>
              row.map((value) =>
                value instanceof Uint8Array
                  ? value.slice().buffer
                  : typeof value === "bigint" || typeof value === "boolean"
                    ? Number(value)
                    : value,
              ),
            );
          } finally {
            statement.finalize();
          }
        }),
      );
      const sql: Contracts.SqlHost = {
        dialect: "sqlite",
        sole_writer: true,
        transaction: (_kind, _op, statements) => transaction(statements),
      };
      // Each runtime compiles its own module: on Bun a module that several share can compute
      // another GateLog key for the same session, which then reads as empty. It compiles
      // synchronously, since Bun can leave `WebAssembly.compile` pending for many seconds.
      return { module: () => new WebAssembly.Module(bytes), sql };
    }),
  );
