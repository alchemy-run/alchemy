import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { RuntimeContext } from "../RuntimeContext.ts";
import type { ObjectStorage } from "./ObjectHost.ts";
import type { DurableObjectStorage } from "./Workerd/DurableObjectStorage.ts";

export interface SqlStorage {
  readonly sql: Pick<DurableObjectStorage["sql"], "exec">;
  readonly transaction: DurableObjectStorage["transaction"];
}

/**
 * One execution per object. The engine wraps each change that wakes the run
 * and the corresponding callback in the same storage transaction.
 */
export interface Journal {
  readonly read: Effect.Effect<ExecutionRow | undefined>;
  readonly start: (id: string, payload: string, parent: string | null) => Effect.Effect<void>;
  readonly storeResult: (result: string) => Effect.Effect<boolean>;
  readonly clearParent: Effect.Effect<void>;
  readonly interrupt: Effect.Effect<void>;
  readonly ran: Effect.Effect<boolean>;
  readonly markRan: Effect.Effect<void>;
  readonly advance: Effect.Effect<number>;
  readonly activity: (key: string) => Effect.Effect<string | undefined>;
  readonly storeActivity: (key: string, exit: string) => Effect.Effect<void>;
  readonly deferred: (name: string) => Effect.Effect<string | undefined>;
  readonly complete: (name: string, exit: string) => Effect.Effect<boolean>;
  readonly clock: (name: string, deferred: string, due: number) => Effect.Effect<number>;
  readonly transaction: <A>(effect: Effect.Effect<A, never, RuntimeContext>) => Effect.Effect<A>;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS workflow_execution (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  execution_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  parent TEXT,
  interrupted INTEGER NOT NULL DEFAULT 0,
  result TEXT
);
CREATE TABLE IF NOT EXISTS workflow_activity (key TEXT PRIMARY KEY, exit TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS workflow_deferred (name TEXT PRIMARY KEY, exit TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS workflow_clock (
  name TEXT PRIMARY KEY,
  deferred TEXT NOT NULL,
  due INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS workflow_progress (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  seq INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS workflow_ran (id INTEGER PRIMARY KEY CHECK (id = 1));
`;

interface ExecutionRow {
  readonly execution_id: string;
  readonly payload: string;
  readonly parent: string | null;
  readonly interrupted: number;
  readonly result: string | null;
  readonly [column: string]: string | number | null;
}

export const openJournal = (
  storage: SqlStorage | ObjectStorage,
  context: Context.Context<RuntimeContext>,
): Effect.Effect<Journal> =>
  "sql" in storage
    ? sqlJournal(storage, context)
    : Effect.succeed(keyValueJournal(storage, context));

// Keep the original schema for executions already running on Workers.
const sqlJournal = (storage: SqlStorage, context: Context.Context<RuntimeContext>) =>
  Effect.gen(function* () {
    const query = <T extends Record<string, string | number | null>>(
      sql: string,
      ...bindings: ReadonlyArray<unknown>
    ): Effect.Effect<ReadonlyArray<T>> =>
      storage.sql.exec<T>(sql, ...bindings).pipe(
        Effect.flatMap((cursor) => cursor.toArray()),
        Effect.provide(context),
      );
    yield* query(SCHEMA);

    return {
      read: Effect.map(query<ExecutionRow>("SELECT * FROM workflow_execution"), (rows) => rows[0]),
      start: (id, payload, parent) =>
        Effect.asVoid(
          query(
            "INSERT INTO workflow_execution (id, execution_id, payload, parent) VALUES (1, ?, ?, ?)",
            id,
            payload,
            parent,
          ),
        ),
      storeResult: (result) =>
        Effect.map(
          query(
            "UPDATE workflow_execution SET result = ? WHERE result IS NULL RETURNING id",
            result,
          ),
          (rows) => rows.length > 0,
        ),
      clearParent: Effect.asVoid(
        query("UPDATE workflow_execution SET parent = NULL WHERE result IS NOT NULL"),
      ),
      interrupt: Effect.asVoid(
        query("UPDATE workflow_execution SET interrupted = 1 WHERE result IS NULL"),
      ),
      ran: Effect.map(query("SELECT 1 FROM workflow_ran"), (rows) => rows.length > 0),
      markRan: Effect.asVoid(query("INSERT OR IGNORE INTO workflow_ran (id) VALUES (1)")),
      advance: Effect.map(
        query<{ seq: number }>(
          "INSERT INTO workflow_progress (id, seq) VALUES (1, 0) ON CONFLICT (id) DO UPDATE SET seq = seq + 1 RETURNING seq",
        ),
        (rows) => rows[0]!.seq,
      ),
      activity: (key) =>
        Effect.map(
          query<{ exit: string }>("SELECT exit FROM workflow_activity WHERE key = ?", key),
          (rows) => rows[0]?.exit,
        ),
      storeActivity: (key, exit) =>
        Effect.asVoid(
          query("INSERT OR REPLACE INTO workflow_activity (key, exit) VALUES (?, ?)", key, exit),
        ),
      deferred: (name) =>
        Effect.map(
          query<{ exit: string }>("SELECT exit FROM workflow_deferred WHERE name = ?", name),
          (rows) => rows[0]?.exit,
        ),
      complete: (name, exit) =>
        Effect.map(
          query(
            "INSERT OR IGNORE INTO workflow_deferred (name, exit) VALUES (?, ?) RETURNING name",
            name,
            exit,
          ),
          (rows) => rows.length > 0,
        ),
      clock: (name, deferred, due) =>
        Effect.gen(function* () {
          yield* query(
            "INSERT OR IGNORE INTO workflow_clock (name, deferred, due) VALUES (?, ?, ?)",
            name,
            deferred,
            due,
          );
          const [clock] = yield* query<{ due: number }>(
            "SELECT due FROM workflow_clock WHERE name = ?",
            name,
          );
          return clock!.due;
        }),
      transaction: (effect) =>
        storage.transaction(effect).pipe(Effect.orDie, Effect.provide(context)),
    } satisfies Journal;
  });

const keyValueJournal = (
  storage: ObjectStorage,
  context: Context.Context<RuntimeContext>,
): Journal => {
  const read = storage.get<ExecutionRow>("execution");
  const deferred = (name: string) => storage.get<string>(`deferred/${name}`);
  return {
    read,
    start: (id, payload, parent) =>
      storage.put<ExecutionRow>("execution", {
        execution_id: id,
        payload,
        parent,
        interrupted: 0,
        result: null,
      }),
    storeResult: (result) =>
      Effect.gen(function* () {
        const row = yield* read;
        if (row?.result !== null) return false;
        yield* storage.put("execution", { ...row, result });
        return true;
      }),
    clearParent: storage.transaction(
      Effect.gen(function* () {
        const row = yield* read;
        if (row && row.result !== null) yield* storage.put("execution", { ...row, parent: null });
      }),
    ),
    interrupt: Effect.gen(function* () {
      const row = yield* read;
      if (row?.result === null) yield* storage.put("execution", { ...row, interrupted: 1 });
    }),
    ran: Effect.map(storage.get<boolean>("ran"), (ran) => ran === true),
    markRan: storage.put("ran", true),
    advance: Effect.gen(function* () {
      const seq = ((yield* storage.get<number>("progress")) ?? -1) + 1;
      yield* storage.put("progress", seq);
      return seq;
    }),
    activity: (key) => storage.get<string>(`activity/${key}`),
    storeActivity: (key, exit) => storage.put(`activity/${key}`, exit),
    deferred,
    complete: (name, exit) =>
      Effect.gen(function* () {
        if ((yield* deferred(name)) !== undefined) return false;
        yield* storage.put(`deferred/${name}`, exit);
        return true;
      }),
    clock: (name, _deferred, due) =>
      storage.transaction(
        Effect.gen(function* () {
          const key = `clock/${name}`;
          const existing = yield* storage.get<number>(key);
          if (existing !== undefined) return existing;
          yield* storage.put(key, due);
          return due;
        }),
      ),
    transaction: (effect) => storage.transaction(effect).pipe(Effect.provide(context)),
  };
};
