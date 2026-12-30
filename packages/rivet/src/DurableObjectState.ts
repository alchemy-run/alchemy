import { EventLifetime } from "alchemy/Workers/EventLifetime";
import { gateExclusive, gateStorage } from "alchemy/Workers/InputGate";
import type { Alarm, CallbackStorage } from "alchemy/Workers/StorageCallbacks";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import { notAwaited, openSection, within, type Activation } from "./internal/Calls.ts";
import type { SocketRegistry } from "./internal/Sockets.ts";
import type { WebSocket } from "./WebSocket.ts";

/**
 * The least of a RivetKit actor context the state needs: its raw SQLite
 * database, its scheduler, its key and `waitUntil`. Declared structurally so
 * this module never imports RivetKit at plan time.
 *
 * @internal
 */
export interface ActorContextLike {
  readonly key: ReadonlyArray<string>;
  readonly db: ActorDatabase;
  readonly schedule: {
    at(timestamp: number, action: string, ...args: unknown[]): Promise<string>;
    cancel(id: string): Promise<boolean>;
  };
  waitUntil(promise: Promise<unknown>): void;
  /** Keep the actor awake until `promise` settles. */
  keepAwake<T>(promise: Promise<T>): Promise<T>;
  /** Ask RivetKit to put the actor to sleep. */
  sleep(): void;
  /** Ask RivetKit to destroy the actor and its storage. */
  destroy(): void;
}

/** An actor's raw SQLite database, or a transaction on it. @internal */
export interface ActorDatabase {
  execute<Row extends Record<string, unknown> = Record<string, unknown>>(
    query: string,
    ...args: unknown[]
  ): Promise<Row[]>;
  /**
   * Run `callback` in an isolated transaction: commit if it resolves, roll
   * back if it throws. RivetKit rolls it back after `timeout` ms.
   */
  transaction<T>(
    callback: (tx: ActorDatabase) => Promise<T>,
    options?: { readonly timeout?: number },
  ): Promise<T>;
}

/** `SqlCursor.one` found no row, or more than one. */
export class SqlRowCountMismatch extends Data.TaggedError("Rivet.SqlRowCountMismatch")<{
  readonly message: string;
  readonly rows: number;
}> {}

/** A cursor over the rows a SQL statement returned. */
export interface SqlCursor<T> {
  /** Every row. */
  toArray(): Effect.Effect<T[]>;
  /** The only row. */
  one(): Effect.Effect<T, SqlRowCountMismatch>;
}

/** A transaction ran past its timeout: it was interrupted and rolled back. */
export class TransactionTimedOut extends Data.TaggedError("Rivet.TransactionTimedOut")<{
  readonly message: string;
}> {}

/** Options for {@link DurableObjectStorage.transaction}. */
export interface TransactionOptions {
  /**
   * How long the transaction may run before it's interrupted, rolled back,
   * and dies with {@link TransactionTimedOut}.
   * @default "30 seconds"
   */
  timeout?: Duration.Input;
}

/** Options for {@link DurableObjectStorage.list}. */
export interface ListOptions {
  /** Only keys that start with this prefix. */
  prefix?: string;
  /** Only keys at or after this key. */
  start?: string;
  /** Only keys before this key. */
  end?: string;
  /** Return keys in descending order. */
  reverse?: boolean;
  /** Return at most this many entries. */
  limit?: number;
}

/**
 * A Durable Object's own storage, backed by the actor's SQLite database on
 * the Rivet control plane: a key-value store, raw SQL, and one alarm.
 */
export interface DurableObjectStorage {
  get<T>(key: string): Effect.Effect<T | undefined>;
  put<T>(key: string, value: T): Effect.Effect<void>;
  /** Write every entry, in as few statements as the database allows. */
  put<T>(entries: Record<string, T>): Effect.Effect<void>;
  /** Whether the key existed. */
  delete(key: string): Effect.Effect<boolean>;
  /** How many of the keys existed. */
  delete(keys: ReadonlyArray<string>): Effect.Effect<number>;
  list<T>(options?: ListOptions): Effect.Effect<Map<string, T>>;
  /** Delete every key-value entry. SQL tables you created are kept. */
  deleteAll(): Effect.Effect<void>;
  readonly sql: {
    exec<T extends Record<string, unknown> = Record<string, unknown>>(
      query: string,
      ...bindings: unknown[]
    ): Effect.Effect<SqlCursor<T>>;
  };
  /** Run the object's `alarm` handler at `scheduledTime` (ms since epoch). */
  setAlarm(scheduledTime: number | Date): Effect.Effect<void>;
  /** When the alarm fires, in ms since epoch, or `null`. */
  getAlarm(): Effect.Effect<number | null>;
  deleteAlarm(): Effect.Effect<void>;
  /**
   * Run `effect` as one transaction: its storage operations commit together
   * if it succeeds and roll back if it fails, and no other call touches
   * storage until it finishes. It runs for at most `options.timeout`. A call
   * back into this instance from inside that needs storage fails with HTTP
   * 508 instead of waiting for it.
   */
  transaction<A, E, R>(
    effect: Effect.Effect<A, E, R>,
    options?: TransactionOptions,
  ): Effect.Effect<A, E, R>;
}

/** The instance a Durable Object's methods run against. */
export interface DurableObjectStateShape {
  /** The name the instance was addressed by (`getByName(name)`): the first part of its key. */
  readonly id: { readonly name: string; toString(): string };
  /** The whole key the instance was addressed by (`getByKey(key)`). */
  readonly key: ReadonlyArray<string>;
  readonly storage: DurableObjectStorage;
  /** Keep the instance awake until `effect` completes. */
  waitUntil<A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<void, never, R>;
  /**
   * Put the instance to sleep now rather than once it has been idle a
   * while. `onSleep` runs first, its storage is kept, and its next call
   * wakes it.
   */
  sleep(): Effect.Effect<void>;
  /**
   * Destroy the instance and its storage once its calls finish. `onDestroy`
   * runs first. The next call to the same name starts an empty instance.
   */
  destroy(): Effect.Effect<void>;
  /**
   * The open WebSockets this instance accepted with `Rivet.upgrade()`; with
   * `tag`, only those accepted with it.
   */
  getWebSockets(tag?: string): Effect.Effect<ReadonlyArray<WebSocket>>;
  /** @internal */
  readonly [CallbackHostId]: CallbackHost;
}

/** The running Durable Object instance's state. */
export class DurableObjectState extends Context.Service<
  DurableObjectState,
  DurableObjectStateShape
>()("Rivet.DurableObjectState") {}

/** The action RivetKit calls when an object's alarm comes due. @internal */
export const ALARM_ACTION = "__alchemy_alarm";

/** The action RivetKit calls when an object's callbacks are due. @internal */
export const CALLBACKS_ACTION = "__alchemy_callbacks";

/**
 * The key of an instance's {@link CallbackHost} on its state.
 *
 * @internal For `DurableObjectCallbacks`.
 */
export const CallbackHostId: unique symbol = Symbol.for("@alchemy.run/rivet/CallbackHost");

/**
 * Where an instance's durable callbacks keep their jobs, and how they wake
 * it: a table of their own, and a RivetKit schedule of their own, apart from
 * the instance's storage and its one alarm.
 *
 * @internal For `DurableObjectCallbacks`.
 */
export interface CallbackHost {
  readonly storage: CallbackStorage;
  readonly wake: Alarm;
  /** Run `fire` when a wake comes due. */
  readonly onWake: (fire: Effect.Effect<void>) => void;
}

/** What runs when an instance's callbacks are due. @internal */
export interface CallbackWakeHandler {
  fire: Effect.Effect<void> | undefined;
}

const KV_TABLE = "_alchemy_kv";
const META_TABLE = "_alchemy_meta";
const CALLBACKS_TABLE = "_alchemy_callbacks";
const CALLBACKS_WAKE_KEY = "callbacks_wake";
const ALARM_KEY = "alarm";

/**
 * The alarm that's set: its RivetKit schedule (absent until a transaction
 * that set it commits), when, the token it fires with, how many times its
 * handler has failed and been retried, and the activation running its
 * handler, if one is.
 */
interface StoredAlarm {
  readonly id?: string;
  readonly at: number;
  readonly token: string;
  readonly retries?: number;
  readonly running?: string;
}

/** A failed alarm is retried this many times, as on Cloudflare. */
const ALARM_RETRIES = 6;
/** The first retry's delay; each one after doubles it. */
const ALARM_RETRY_DELAY = 2_000;
/**
 * RivetKit drops a schedule as it fires it, so an alarm whose handler is
 * running keeps a schedule of its own due this long after: renewed while
 * the handler runs, and firing on the next activation if the node dies
 * before it finishes, which runs the handler again.
 */
const ALARM_LEASE = 30_000;

/**
 * RivetKit fires a schedule within moments of its time. A wake nothing here
 * runs this long after its own has none left: storage failed, or its node
 * stopped, between RivetKit dropping the schedule and the wake being claimed.
 */
const ORPHANED_AFTER = 60_000;
/** How long a new activation gives RivetKit to fire what is due before it checks for orphans. */
const RESCUE_AFTER = 5_000;

/** The first wait before storage that refused a wake is tried again; each one after doubles it. */
const WAKE_RETRY_DELAY = 100;
const WAKE_RETRY_LIMIT = 5_000;

/**
 * Run `effect`, a step a wake depends on, until it succeeds or the actor
 * stops. RivetKit fires a schedule once, and an engine under load refuses
 * writes: a step given up on would leave the wake stored with nothing to
 * fire it. Each attempt must be safe to repeat.
 *
 * @internal
 */
export const untilStored = <A, R>(stopping: AbortSignal, effect: Effect.Effect<A, never, R>) =>
  Effect.gen(function* () {
    let wait = WAKE_RETRY_DELAY;
    while (true) {
      const exit = yield* Effect.exit(effect);
      if (Exit.isSuccess(exit)) return exit.value;
      if (stopping.aborted || Cause.hasInterruptsOnly(exit.cause)) {
        return yield* Effect.failCause(exit.cause);
      }
      yield* Effect.sleep(wait);
      wait = Math.min(wait * 2, WAKE_RETRY_LIMIT);
    }
  });

/**
 * Schedule a wake that has been recorded, once the open transaction (if any)
 * commits: RivetKit's scheduler waits on it until then. The record stands
 * whether or not RivetKit takes the schedule now, so a refusal doesn't fail
 * the call: the schedule is tried again behind it, with the actor kept
 * awake. Only an actor that is stopping fails the call, which its caller
 * then sends to the next activation.
 */
const scheduleRecorded = Effect.fnUntraced(function* (
  c: ActorContextLike,
  activation: Activation,
  schedule: Effect.Effect<void>,
) {
  const inBackground = Effect.flatMap(Effect.context<never>(), (context) =>
    Effect.sync(() => {
      const work = untilStored(activation.stopping, schedule).pipe(
        Effect.catchCause((cause) =>
          Effect.logError("Durable Object wake could not be scheduled", cause),
        ),
      );
      void c.keepAwake(Effect.runPromiseWith(context)(work));
    }),
  );
  const work = watched(schedule).pipe(
    // Storage can close an instant before RivetKit marks the actor as
    // stopping: the second attempt tells that from a refusal.
    Effect.catchCause(() => Effect.andThen(Effect.sleep(WAKE_RETRY_DELAY), watched(schedule))),
    Effect.catchCause((cause) =>
      activation.stopping.aborted ? Effect.failCause(cause) : inBackground,
    ),
  );
  const transaction = yield* currentTransaction;
  if (transaction === undefined) yield* work;
  else transaction.afterCommit.push(work);
});

const TRANSACTION_TIMEOUT: Duration.Input = "30 seconds";
/** RivetKit's own transaction timeout trails ours, so ours ends it first. */
const TRANSACTION_TIMEOUT_MARGIN = 5_000;

/** Create Alchemy's storage tables. Run from the actor's database migration. @internal */
export const migrateStorage = async (db: ActorContextLike["db"]) => {
  await db.execute(
    `CREATE TABLE IF NOT EXISTS ${KV_TABLE} (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)`,
  );
  await db.execute(
    `CREATE TABLE IF NOT EXISTS ${META_TABLE} (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)`,
  );
  await db.execute(
    `CREATE TABLE IF NOT EXISTS ${CALLBACKS_TABLE} (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)`,
  );
};

// Values keep their structured-clone shape (Maps, Dates, typed arrays):
// v8-serialized, base64 in a TEXT column.
let v8Module: Promise<typeof import("node:v8")> | undefined;
const v8 = () => (v8Module ??= import("node:v8"));
const encode = (value: unknown) =>
  Effect.promise(async () => Buffer.from((await v8()).serialize(value)).toString("base64"));
const decode = <T>(text: string) =>
  Effect.promise(async () => (await v8()).deserialize(Buffer.from(text, "base64")) as T);

/**
 * Rows one statement writes or deletes: well inside SQLite's limit on bound
 * parameters. Each statement is a round trip, so a write of many keys takes
 * a few instead of one per key.
 */
const STATEMENT_ROWS = 200;

const chunks = <A>(items: ReadonlyArray<A>, size: number): Array<ReadonlyArray<A>> => {
  const out: Array<ReadonlyArray<A>> = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

/**
 * The transaction storage runs in, inside `storage.transaction`, and the
 * scheduler work to run once it commits: RivetKit's scheduler writes through
 * the outer database, which the transaction holds until then.
 */
interface Transaction {
  readonly db: ActorDatabase;
  readonly afterCommit: Array<Effect.Effect<void>>;
  readonly parent: Transaction | undefined;
  /** Cleared once the transaction's code finishes. */
  open: boolean;
}

const CurrentTransaction = Context.Reference<Transaction | undefined>(
  "Rivet/DurableObjectState/CurrentTransaction",
  { defaultValue: () => undefined },
);

/**
 * The innermost transaction still open. Work a transaction started that
 * outlives it (handed to `waitUntil`, or forked) runs in the one around it,
 * or outside any once all have finished.
 */
/**
 * The call storage runs for, marked `failed` once one of its storage
 * operations fails. Absent outside a call. @internal
 */
export const CallStorage = Context.Reference<{ failed: boolean } | undefined>(
  "Rivet/DurableObjectState/CallStorage",
  { defaultValue: () => undefined },
);

/** `effect`, a storage operation, marking the call it runs for when it fails. */
const watched = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.onError(effect, () =>
    Effect.map(CallStorage, (call) => {
      if (call !== undefined) call.failed = true;
    }),
  );

const currentTransaction = Effect.map(CurrentTransaction, (transaction) => {
  let open = transaction;
  while (open !== undefined && !open.open) open = open.parent;
  return open;
});

const query = <Row extends Record<string, unknown>>(
  c: ActorContextLike,
  sql: string,
  ...args: unknown[]
) =>
  Effect.gen(function* () {
    const db = (yield* currentTransaction)?.db ?? c.db;
    return yield* watched(Effect.promise(() => db.execute<Row>(sql, ...args)));
  });

/** Thrown inside a RivetKit transaction to roll it back. */
const rollback = Symbol("Rivet/DurableObjectState/rollback");

interface OpenedTransaction {
  readonly tx: ActorDatabase;
  /** Commit or roll back, and wait for it. */
  readonly end: (commit: boolean) => Promise<void>;
}

/**
 * Begin a RivetKit transaction and hand it back, open, so its work runs on
 * the calling fiber (interruptible, with the caller's context) rather than
 * inside RivetKit's callback.
 */
const beginTransaction = (db: ActorDatabase, timeout: number) =>
  Effect.callback<OpenedTransaction>((resume) => {
    let interrupted = false;
    const done: Promise<void> = db
      .transaction(
        (tx) =>
          new Promise<void>((resolve, reject) => {
            const end = (commit: boolean) => {
              if (commit) resolve();
              else reject(rollback);
              return done;
            };
            // Interrupted before it began: nothing will end it.
            if (interrupted) void end(false);
            else resume(Effect.succeed({ tx, end }));
          }),
        { timeout },
      )
      .catch((error: unknown) => {
        if (error !== rollback) throw error;
      });
    // It failed to begin (or to commit, once it has been handed back).
    done.catch((error: unknown) => resume(Effect.die(error)));
    return Effect.sync(() => {
      interrupted = true;
    });
  });

/** The stored alarm, and the row it was read from. */
const readAlarmRow = (c: ActorContextLike) =>
  query<{ value: string }>(c, `SELECT value FROM ${META_TABLE} WHERE key = ?`, ALARM_KEY).pipe(
    Effect.map((rows) =>
      rows[0] === undefined
        ? undefined
        : { raw: rows[0].value, alarm: JSON.parse(rows[0].value) as StoredAlarm },
    ),
  );

const readAlarm = (c: ActorContextLike) => Effect.map(readAlarmRow(c), (row) => row?.alarm);

/** Replace the alarm stored as `raw` with `alarm`, or delete it; false if it changed since. */
const swapAlarm = (c: ActorContextLike, raw: string, alarm: StoredAlarm | undefined) =>
  (alarm === undefined
    ? query(
        c,
        `DELETE FROM ${META_TABLE} WHERE key = ? AND value = ? RETURNING key`,
        ALARM_KEY,
        raw,
      )
    : query(
        c,
        `UPDATE ${META_TABLE} SET value = ? WHERE key = ? AND value = ? RETURNING key`,
        JSON.stringify(alarm),
        ALARM_KEY,
        raw,
      )
  ).pipe(Effect.map((rows) => rows.length > 0));

const writeAlarm = (c: ActorContextLike, alarm: StoredAlarm) =>
  query(
    c,
    `INSERT INTO ${META_TABLE} (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ALARM_KEY,
    JSON.stringify(alarm),
  );

// A schedule that has already fired, or a stale one, carries a token that
// no longer matches, so one left uncancelled is harmless.
const cancelSchedule = (c: ActorContextLike, alarm: StoredAlarm | undefined) =>
  alarm?.id === undefined
    ? Effect.void
    : Effect.asVoid(Effect.promise(() => c.schedule.cancel(alarm.id!)));

/** Set the alarm for `at`, replacing any that's set. */
const setAlarm = (c: ActorContextLike, activation: Activation, at: number, retries?: number) =>
  Effect.gen(function* () {
    const existing = yield* readAlarm(c);
    // The token tells the firing alarm whether it's still the one set.
    const token = yield* SecureRandom.SecureRandom.pipe(
      Effect.flatMap((random) => random.uuidV4()),
      Effect.provide(SecureRandom.layerWebCrypto),
    );
    // Recorded before it's scheduled, as one due now may fire at once, and
    // with the transaction that sets it, if one does.
    const pending: StoredAlarm = { at, token, retries };
    yield* writeAlarm(c, pending);
    yield* scheduleRecorded(
      c,
      activation,
      Effect.gen(function* () {
        const id = yield* Effect.promise(() => c.schedule.at(at, ALARM_ACTION, token));
        yield* query(
          c,
          `UPDATE ${META_TABLE} SET value = ? WHERE key = ? AND value = ?`,
          JSON.stringify({ ...pending, id } satisfies StoredAlarm),
          ALARM_KEY,
          JSON.stringify(pending),
        );
        // The one it replaces no longer matches: uncancelled, it does nothing.
        yield* Effect.ignoreCause(cancelSchedule(c, existing));
      }),
    );
  });

/** Build the state for one actor activation. @internal */
/**
 * Forget the wake that came due, before its callbacks run: they set the next
 * one, and a wake left set would hide it.
 *
 * @internal
 */
export const clearCallbackWake = (c: ActorContextLike) =>
  Effect.asVoid(query(c, `DELETE FROM ${META_TABLE} WHERE key = ?`, CALLBACKS_WAKE_KEY));

const makeCallbackHost = (
  c: ActorContextLike,
  activation: Activation,
  handler: CallbackWakeHandler,
): CallbackHost => ({
  storage: {
    get: <T>(key: string) =>
      query<{ value: string }>(c, `SELECT value FROM ${CALLBACKS_TABLE} WHERE key = ?`, key).pipe(
        Effect.flatMap((rows) =>
          rows[0] === undefined ? Effect.undefined : decode<T>(rows[0].value),
        ),
      ),
    put: (key, value) =>
      Effect.gen(function* () {
        yield* query(
          c,
          `INSERT INTO ${CALLBACKS_TABLE} (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
          key,
          yield* encode(value),
        );
      }),
    delete: (key) =>
      query(c, `DELETE FROM ${CALLBACKS_TABLE} WHERE key = ? RETURNING key`, key).pipe(
        Effect.map((rows) => rows.length > 0),
      ),
    list: <T>({ prefix }: { readonly prefix: string }) =>
      Effect.gen(function* () {
        const rows = yield* query<{ key: string; value: string }>(
          c,
          `SELECT key, value FROM ${CALLBACKS_TABLE} WHERE substr(key, 1, ?) = ? ORDER BY key`,
          prefix.length,
          prefix,
        );
        const entries = new Map<string, T>();
        for (const row of rows) entries.set(row.key, yield* decode<T>(row.value));
        return entries;
      }),
  },
  wake: {
    // A wake set and then replaced still fires; it finds nothing due.
    set: (at) =>
      Effect.gen(function* () {
        yield* query(
          c,
          `INSERT INTO ${META_TABLE} (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
          CALLBACKS_WAKE_KEY,
          String(at),
        );
        yield* scheduleRecorded(
          c,
          activation,
          Effect.asVoid(Effect.promise(() => c.schedule.at(at, CALLBACKS_ACTION))),
        );
      }),
    get: Effect.gen(function* () {
      const rows = yield* query<{ value: string }>(
        c,
        `SELECT value FROM ${META_TABLE} WHERE key = ?`,
        CALLBACKS_WAKE_KEY,
      );
      if (rows[0] === undefined) return null;
      const at = Number(rows[0].value);
      // Nothing will fire it: the next one asked for is set in its place.
      return at < (yield* Clock.currentTimeMillis) - ORPHANED_AFTER ? null : at;
    }),
  },
  onWake: (fire) => {
    handler.fire = fire;
  },
});

export const makeDurableObjectState = (
  c: ActorContextLike,
  activation: Activation,
  sockets: SocketRegistry,
  callbacks: CallbackWakeHandler = { fire: undefined },
): DurableObjectStateShape => {
  const name = c.key[0] ?? "";

  const ops: Omit<DurableObjectStorage, "transaction"> = {
    get: <T>(key: string) =>
      query<{ value: string }>(c, `SELECT value FROM ${KV_TABLE} WHERE key = ?`, key).pipe(
        Effect.flatMap((rows) =>
          rows[0] === undefined ? Effect.undefined : decode<T>(rows[0].value),
        ),
      ),
    put: ((keyOrEntries: string | Record<string, unknown>, value?: unknown) =>
      Effect.forEach(
        chunks(
          typeof keyOrEntries === "string"
            ? [[keyOrEntries, value] as const]
            : Object.entries(keyOrEntries),
          STATEMENT_ROWS,
        ),
        (rows) =>
          Effect.gen(function* () {
            const args: unknown[] = [];
            for (const [key, entry] of rows) args.push(key, yield* encode(entry));
            yield* query(
              c,
              `INSERT INTO ${KV_TABLE} (key, value) VALUES ${rows.map(() => "(?, ?)").join(", ")} ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
              ...args,
            );
          }),
        { discard: true },
      )) as DurableObjectStorage["put"],
    delete: ((keyOrKeys: string | ReadonlyArray<string>) =>
      Effect.map(
        Effect.forEach(
          chunks(typeof keyOrKeys === "string" ? [keyOrKeys] : keyOrKeys, STATEMENT_ROWS),
          (keys) =>
            query<{ key: string }>(
              c,
              `DELETE FROM ${KV_TABLE} WHERE key IN (${keys.map(() => "?").join(", ")}) RETURNING key`,
              ...keys,
            ),
        ),
        (deleted) => {
          const count = deleted.reduce((sum, rows) => sum + rows.length, 0);
          return typeof keyOrKeys === "string" ? count > 0 : count;
        },
      )) as DurableObjectStorage["delete"],
    list: <T>(options: ListOptions = {}) =>
      Effect.gen(function* () {
        const clauses: string[] = [];
        const args: unknown[] = [];
        if (options.prefix !== undefined && options.prefix !== "") {
          clauses.push("substr(key, 1, ?) = ?");
          args.push(options.prefix.length, options.prefix);
        }
        if (options.start !== undefined) {
          clauses.push("key >= ?");
          args.push(options.start);
        }
        if (options.end !== undefined) {
          clauses.push("key < ?");
          args.push(options.end);
        }
        const where = clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : "";
        const order = options.reverse ? "DESC" : "ASC";
        const limit = options.limit !== undefined ? ` LIMIT ${Math.max(0, options.limit | 0)}` : "";
        const rows = yield* query<{ key: string; value: string }>(
          c,
          `SELECT key, value FROM ${KV_TABLE}${where} ORDER BY key ${order}${limit}`,
          ...args,
        );
        const entries = new Map<string, T>();
        for (const row of rows) {
          entries.set(row.key, yield* decode<T>(row.value));
        }
        return entries;
      }),
    deleteAll: () => query(c, `DELETE FROM ${KV_TABLE}`).pipe(Effect.asVoid),
    sql: {
      exec: <T extends Record<string, unknown>>(sql: string, ...bindings: unknown[]) =>
        query<T>(c, sql, ...bindings).pipe(
          Effect.map((rows): SqlCursor<T> => ({
            toArray: () => Effect.succeed(rows),
            one: () =>
              rows.length === 1
                ? Effect.succeed(rows[0]!)
                : Effect.fail(
                    new SqlRowCountMismatch({
                      message: `Expected exactly one row, got ${rows.length}`,
                      rows: rows.length,
                    }),
                  ),
          })),
        ),
    },
    setAlarm: (scheduledTime) =>
      setAlarm(
        c,
        activation,
        typeof scheduledTime === "number" ? scheduledTime : scheduledTime.getTime(),
      ),
    // A running alarm isn't set any more, as on Cloudflare. Nor is one
    // nothing will fire: whoever asks sets it again.
    getAlarm: () =>
      Effect.gen(function* () {
        const alarm = yield* readAlarm(c);
        if (alarm === undefined || alarm.running !== undefined) return null;
        const orphaned =
          alarm.at < (yield* Clock.currentTimeMillis) - ORPHANED_AFTER &&
          !activation.alarms.has(alarm.token);
        return orphaned ? null : alarm.at;
      }),
    deleteAlarm: () =>
      Effect.gen(function* () {
        const existing = yield* readAlarm(c);
        if (existing === undefined) return;
        yield* query(c, `DELETE FROM ${META_TABLE} WHERE key = ?`, ALARM_KEY);
        const transaction = yield* currentTransaction;
        // Deleted, it finds nothing to run if it fires all the same.
        const cancel = Effect.ignoreCause(cancelSchedule(c, existing));
        if (transaction === undefined) yield* cancel;
        else transaction.afterCommit.push(cancel);
      }),
  };

  // Calls run concurrently and every operation is a round trip. A class
  // given `Workers.InputGate` runs each one through the instance's gate, so a
  // call's storage, with only plain code between, can't interleave with
  // another call's; without it, `gateStorage` runs them as they come. A call
  // a transaction here waits on would wait on the transaction forever: it
  // fails.
  const gated = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.andThen(notAwaited(activation), gateStorage(effect));
  const storage: DurableObjectStorage = {
    get: <T>(key: string) => gated(ops.get<T>(key)),
    put: ((keyOrEntries: string | Record<string, unknown>, value?: unknown) =>
      gated(
        typeof keyOrEntries === "string" ? ops.put(keyOrEntries, value) : ops.put(keyOrEntries),
      )) as DurableObjectStorage["put"],
    delete: ((keyOrKeys: string | ReadonlyArray<string>) =>
      typeof keyOrKeys === "string"
        ? gated(ops.delete(keyOrKeys))
        : gated(ops.delete(keyOrKeys))) as DurableObjectStorage["delete"],
    list: <T>(options?: ListOptions) => gated(ops.list<T>(options)),
    deleteAll: () => gated(ops.deleteAll()),
    sql: {
      exec: <T extends Record<string, unknown>>(sql: string, ...bindings: unknown[]) =>
        gated(ops.sql.exec<T>(sql, ...bindings)),
    },
    setAlarm: (scheduledTime) => gated(ops.setAlarm(scheduledTime)),
    getAlarm: () => gated(ops.getAlarm()),
    deleteAlarm: () => gated(ops.deleteAlarm()),
    transaction: <A, E, R>(effect: Effect.Effect<A, E, R>, options?: TransactionOptions) =>
      Effect.andThen(
        notAwaited(activation),
        gateExclusive(
          Effect.gen(function* () {
            const timeout = Duration.fromInputUnsafe(options?.timeout ?? TRANSACTION_TIMEOUT);
            const parent = yield* currentTransaction;
            const afterCommit: Array<Effect.Effect<void>> = [];
            // Calls made from inside carry the section's token, so one that
            // comes back here fails instead of waiting on the transaction.
            const section = openSection(activation);
            const result = yield* Effect.acquireUseRelease(
              watched(
                beginTransaction(
                  parent?.db ?? c.db,
                  Duration.toMillis(timeout) + TRANSACTION_TIMEOUT_MARGIN,
                ),
              ),
              ({ tx }) => {
                const transaction: Transaction = { db: tx, afterCommit, parent, open: true };
                return effect.pipe(
                  Effect.provideService(CurrentTransaction, transaction),
                  within(section),
                  Effect.timeoutOrElse({
                    duration: timeout,
                    orElse: () =>
                      Effect.die(
                        new TransactionTimedOut({
                          message: `The transaction ran past its ${Duration.format(timeout)} timeout and was rolled back.`,
                        }),
                      ),
                  }),
                  Effect.ensuring(
                    Effect.sync(() => {
                      transaction.open = false;
                      activation.open.delete(section.token);
                    }),
                  ),
                );
              },
              ({ end }, exit) => watched(Effect.promise(() => end(Exit.isSuccess(exit)))),
            );
            // A nested transaction's scheduler work waits for the outermost.
            if (parent !== undefined) parent.afterCommit.push(...afterCommit);
            else yield* Effect.forEach(afterCommit, (work) => work, { discard: true });
            return result;
          }),
        ),
      ),
  };

  return {
    id: { name, toString: () => name },
    key: c.key,
    storage,
    sleep: () => Effect.sync(() => c.sleep()),
    destroy: () => Effect.sync(() => c.destroy()),
    getWebSockets: (tag) => Effect.sync(() => sockets.all(tag)),
    [CallbackHostId]: makeCallbackHost(c, activation, callbacks),
    // As on Cloudflare: the work runs with the caller's context and a scope
    // of its own, and the call's scope stays open until it settles.
    waitUntil: (effect) =>
      Effect.gen(function* () {
        const context = yield* Effect.context<never>();
        const lifetime = yield* Effect.serviceOption(EventLifetime);
        yield* Effect.sync(() => {
          const promise = Effect.runPromiseWith(context)(effect.pipe(Effect.scoped) as never);
          if (Option.isSome(lifetime)) lifetime.value.extend(promise);
          c.waitUntil(promise);
        });
      }),
  };
};

/**
 * Claim a fired alarm for `activation` and return it, or `undefined` when
 * its handler shouldn't run: it was replaced or deleted after RivetKit
 * started firing it. One an earlier activation claimed never finished: it
 * runs again, counted as a retry. The claimed alarm reads as `null` from
 * `getAlarm` while its handler runs, as on Cloudflare. Goes through the input
 * gate, so it can't land inside a call's `setAlarm`.
 */
const claimFiredAlarm = (c: ActorContextLike, activation: Activation, token: string) =>
  gateStorage(
    Effect.gen(function* () {
      const row = yield* readAlarmRow(c);
      if (row === undefined || row.alarm.token !== token) return undefined;
      const { alarm } = row;
      // Claimed by an earlier attempt that was stored, though it was reported to fail.
      if (alarm.running === activation.id) return alarm;
      const retries = alarm.running === undefined ? alarm.retries : (alarm.retries ?? 0) + 1;
      if (retries !== undefined && retries > ALARM_RETRIES) {
        yield* Effect.logError(
          `Durable Object alarm did not finish ${ALARM_RETRIES + 1} times; giving up`,
        );
        yield* swapAlarm(c, row.raw, undefined);
        return undefined;
      }
      return yield* leaseAlarm(c, row.raw, { ...alarm, retries, running: activation.id });
    }),
  );

/** Store `alarm` in place of `raw` with a new lease; `undefined` if it changed since. */
const leaseAlarm = Effect.fnUntraced(function* (
  c: ActorContextLike,
  raw: string,
  alarm: StoredAlarm,
) {
  const now = yield* Clock.currentTimeMillis;
  const id = yield* Effect.promise(() =>
    c.schedule.at(now + ALARM_LEASE, ALARM_ACTION, alarm.token),
  );
  const leased: StoredAlarm = { ...alarm, id };
  if (yield* swapAlarm(c, raw, leased)) return leased;
  yield* cancelSchedule(c, leased);
  return undefined;
});

/** The lease of an alarm whose handler still runs on `activation` came due: take another. */
const renewAlarmLease = (c: ActorContextLike, activation: Activation, token: string) =>
  gateStorage(
    Effect.gen(function* () {
      const row = yield* readAlarmRow(c);
      if (row?.alarm.token !== token || row.alarm.running !== activation.id) return;
      yield* leaseAlarm(c, row.raw, row.alarm);
    }),
  );

/**
 * Run the handler of the alarm that fired with `token`, if it's still the
 * one set. A handler that fails, or whose node died while it ran, is
 * retried, as on Cloudflare: up to six times, two seconds after the first
 * failure and twice as long after each one since, unless it set a new
 * alarm itself. Storage that fails around the handler is waited out: the
 * schedule that fired is gone, so nothing else would run it. @internal
 */
export const runFiredAlarm = (
  c: ActorContextLike,
  activation: Activation,
  token: string,
  handler: Effect.Effect<void, unknown> | undefined,
) =>
  Effect.suspend(() => {
    if (activation.alarms.has(token)) {
      return untilStored(activation.stopping, renewAlarmLease(c, activation, token));
    }
    activation.alarms.add(token);
    return Effect.ensuring(
      claimAndRunAlarm(c, activation, token, handler),
      Effect.sync(() => activation.alarms.delete(token)),
    );
  });

const claimAndRunAlarm = (
  c: ActorContextLike,
  activation: Activation,
  token: string,
  handler: Effect.Effect<void, unknown> | undefined,
) =>
  Effect.gen(function* () {
    const fired = yield* untilStored(activation.stopping, claimFiredAlarm(c, activation, token));
    if (fired === undefined) return;
    const exit = yield* Effect.exit(handler ?? Effect.void);
    const retries = fired.retries ?? 0;
    if (Exit.isFailure(exit)) {
      yield* Effect.logError(
        retries < ALARM_RETRIES
          ? `Durable Object alarm failed; retry ${retries + 1} of ${ALARM_RETRIES}`
          : `Durable Object alarm failed ${ALARM_RETRIES + 1} times; giving up`,
        exit.cause,
      );
    }
    const retry = Exit.isFailure(exit) && retries < ALARM_RETRIES;
    const settle = gateStorage(
      Effect.gen(function* () {
        // Until it's settled: a lease renewed meanwhile changes the row.
        while (true) {
          const row = yield* readAlarmRow(c);
          // The handler set a new alarm, which stands.
          if (
            row !== undefined &&
            (row.alarm.token !== fired.token || row.alarm.running !== activation.id)
          ) {
            return;
          }
          if (retry) {
            const now = yield* Clock.currentTimeMillis;
            // Replaces the claimed alarm and cancels its lease.
            return yield* setAlarm(
              c,
              activation,
              now + ALARM_RETRY_DELAY * 2 ** retries,
              retries + 1,
            );
          }
          if (row === undefined) return;
          if (yield* swapAlarm(c, row.raw, undefined)) {
            return yield* Effect.ignoreCause(cancelSchedule(c, row.alarm));
          }
        }
      }),
    );
    yield* untilStored(activation.stopping, settle);
  });

/**
 * Schedule again the wakes an earlier activation left stored with nothing to
 * fire them, once RivetKit has had time to fire those it still holds. Runs
 * with each activation and doesn't keep it awake. One that does fire twice
 * runs once: the first to come claims it.
 *
 * @internal
 */
export const rescueWakes = (c: ActorContextLike, activation: Activation) =>
  Effect.gen(function* () {
    yield* Effect.sleep(RESCUE_AFTER);
    if (activation.stopping.aborted) return;
    yield* untilStored(activation.stopping, gateStorage(rescueOrphans(c, activation)));
  });

const rescueOrphans = Effect.fnUntraced(function* (c: ActorContextLike, activation: Activation) {
  const now = yield* Clock.currentTimeMillis;
  const due = now - RESCUE_AFTER;
  const wake = yield* query<{ value: string }>(
    c,
    `SELECT value FROM ${META_TABLE} WHERE key = ?`,
    CALLBACKS_WAKE_KEY,
  );
  if (wake[0] !== undefined && Number(wake[0].value) < due) {
    yield* Effect.promise(() => c.schedule.at(now, CALLBACKS_ACTION));
  }
  const alarm = yield* readAlarm(c);
  if (alarm === undefined || activation.alarms.has(alarm.token)) return;
  if (alarm.running !== undefined) {
    // Its lease fires within this long, unless that is what was lost.
    if (alarm.at < due) {
      yield* Effect.promise(() => c.schedule.at(now + ALARM_LEASE, ALARM_ACTION, alarm.token));
    }
  } else if (alarm.id === undefined || alarm.at < due) {
    yield* Effect.promise(() => c.schedule.at(Math.max(alarm.at, now), ALARM_ACTION, alarm.token));
  }
});
