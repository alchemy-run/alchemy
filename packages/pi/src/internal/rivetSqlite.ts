/**
 * Pi Durable's SQLite database on a Rivet Durable Object's own SQL. Every
 * statement is a call to the object's storage; a transaction is the
 * storage's, which holds every other call to the object back until it ends.
 *
 * @module
 */
import type { DurableObjectStorage } from "@alchemy.run/rivet/DurableObjectState";
import type { SqliteDatabase, SqliteExecutor, SqliteValue } from "@earendil-works/chord/sqlite";
import * as Cause from "effect/Cause";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

/** Run `effect`, rejecting with what it failed or died with, as Pi's adapters do. */
const toPromise = <A>(
  effect: Effect.Effect<A, unknown>,
  context?: Context.Context<never>,
): Promise<A> =>
  (context === undefined
    ? Effect.runPromiseExit(effect)
    : Effect.runPromiseExitWith(context)(effect)
  ).then((exit) => (Exit.isSuccess(exit) ? exit.value : Promise.reject(Cause.squash(exit.cause))));

/** SQLite binds integers past JavaScript's safe range only as a `bigint`; the object's SQL takes numbers. */
const bindings = (params: ReadonlyArray<SqliteValue>) =>
  params.map((value) => (typeof value === "bigint" ? Number(value) : value));

const executor = (
  storage: DurableObjectStorage,
  context: Context.Context<never> | undefined,
): SqliteExecutor => {
  const rows = <T extends object>(sql: string, params: ReadonlyArray<SqliteValue>) =>
    toPromise(
      Effect.flatMap(storage.sql.exec(sql, ...bindings(params)), (cursor) => cursor.toArray()),
      context,
    ) as Promise<Array<T>>;
  return {
    exec: async (sql) => {
      await rows(sql, []);
    },
    run: async (sql, ...params) => {
      await rows(sql, params);
    },
    runCounted: async (sql, ...params) => {
      await rows(sql, params);
      const [counted] = await rows<{ changes: number }>("SELECT changes() AS changes", []);
      return Number(counted?.changes ?? 0);
    },
    get: async <T extends object>(sql: string, ...params: Array<SqliteValue>) =>
      (await rows<T>(sql, params))[0],
    all: <T extends object>(sql: string, ...params: Array<SqliteValue>) => rows<T>(sql, params),
  };
};

/** The object's SQL as the database Pi's `SqliteStorage` runs on. */
export const rivetSqliteDatabase = (storage: DurableObjectStorage): SqliteDatabase => {
  // `runCounted` reads `changes()` after its statement: outside a transaction
  // both run in one of the storage's, so no other statement comes between.
  const outside = executor(storage, undefined);
  const transaction = <T>(callback: (transaction: SqliteExecutor) => Promise<T>): Promise<T> =>
    toPromise(
      storage.transaction(
        Effect.flatMap(Effect.context<never>(), (context) =>
          // The statements run in the transaction's context, so they are its. A
          // rejection ends it as a defect: the storage rolls it back, and the
          // caller is rejected with that same error.
          Effect.promise(() => callback(executor(storage, context))),
        ),
      ),
    );
  return {
    ...outside,
    runCounted: (sql, ...params) => transaction((inside) => inside.runCounted(sql, ...params)),
    transaction,
    // The object owns its database: nothing to close.
    close: async () => {},
  };
};
