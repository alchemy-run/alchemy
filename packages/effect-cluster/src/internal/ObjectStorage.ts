/**
 * An object's storage over the cluster's Postgres: what the instance has
 * read and written stays in memory, and each commit is one statement.
 *
 * @internal
 */
import type { InputGateShape } from "alchemy/Workers/InputGate";
import type { ListOptions, ObjectStorage } from "alchemy/Workers/ObjectHost";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Semaphore from "effect/Semaphore";
import type { SqlClient } from "effect/sql/SqlClient";

/** Where every instance keeps its storage: one row per key, in the cluster's database. */
export const TABLE = "alchemy_domain_objects";

/**
 * The row that counts an object's commits. Every commit moves it on from
 * the count the instance last saw, in the statement that writes its rows.
 * The storage keeps it to itself: no read answers it.
 */
export const VERSION_KEY = "~version";

/** Rows an instance reads when it starts: an object this small is then all in memory. */
const PRELOAD_ROWS = 128;

/**
 * How long an instance answers from memory without asking the database
 * whether the object is still at its version. Well inside the time a
 * runner's shard locks last, so an instance that still answers from memory
 * is one no other runner has taken over.
 */
const CONFIRM_MILLIS = 5_000;

/**
 * Rows something other than the instance deletes from the database: those
 * under `prefix`, once they are `afterMillis` old. An instance reads such a
 * row again past that age, and not from memory.
 */
export interface Swept {
  readonly prefix: string;
  readonly afterMillis: number;
}

/** Options for {@link objectStorage}. */
export interface ObjectStorageOptions {
  /** The rows a sweep deletes behind the instance, read when one is looked at. */
  readonly swept?: () => ReadonlyArray<Swept>;
}

interface Row {
  readonly key: string;
  readonly value: string;
  /** When it was last written; `null` for a row from before rows kept it. */
  readonly at: string | number | null;
}

/** What an instance keeps in memory at most, in characters of keys and values. */
const CACHE_CHARACTERS = 4 * 1024 * 1024;

/**
 * Another instance of the object committed since this one last read it, so
 * what this one decided from is out of date. Its write is refused, it
 * forgets what it had read, and the call fails: run again, it reads what
 * the other committed.
 */
export class ObjectFenced extends Data.TaggedError("Cluster.ObjectFenced")<{
  readonly message: string;
}> {}

const encode = (value: unknown) => JSON.stringify(value ?? null);
const decode = <T>(text: string) => JSON.parse(text) as T;

/** Surrogates sort after every other UTF-16 unit, as their code points do in UTF-8. */
const rank = (unit: number) =>
  unit >= 0xe000 ? unit - 0x800 : unit >= 0xd800 ? unit + 0x2000 : unit;

/** Keys in the order Postgres keeps them (`COLLATE "C"` over UTF-8: by code point). */
const compare = (a: string, b: string) => {
  if (a === b) return 0;
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) {
    const x = a.charCodeAt(i);
    const y = b.charCodeAt(i);
    if (x !== y) return rank(x) < rank(y) ? -1 : 1;
  }
  return a.length < b.length ? -1 : 1;
};

/** The first key after `key`. */
const after = (key: string) => `${key}\u0000`;

/** The first key after every key with `prefix`; `undefined` when it isn't known. */
const afterPrefix = (prefix: string) => {
  const last = prefix.charCodeAt(prefix.length - 1);
  return last < 0x7f ? prefix.slice(0, -1) + String.fromCharCode(last + 1) : undefined;
};

/** A run of keys, from `from` up to but not `to`; without `to`, to the last key. */
interface Range {
  readonly from: string;
  readonly to: string | undefined;
}

/** The keys a list asks for; `undefined` when its bounds aren't known as keys. */
const rangeOf = ({ prefix, start, startAfter, end }: ListOptions): Range | undefined => {
  let from = "";
  let to: string | undefined;
  if (prefix) {
    from = prefix;
    to = afterPrefix(prefix);
    if (to === undefined) return undefined;
  }
  if (start !== undefined && compare(start, from) > 0) from = start;
  if (startAfter !== undefined && compare(after(startAfter), from) > 0) from = after(startAfter);
  if (end !== undefined && (to === undefined || compare(end, to) < 0)) to = end;
  return { from, to };
};

const isEmpty = ({ from, to }: Range) => to !== undefined && compare(from, to) >= 0;
const within = (key: string, { from, to }: Range) =>
  compare(key, from) >= 0 && (to === undefined || compare(key, to) < 0);

/**
 * What an instance knows of its object's rows: the rows it has read or
 * written, the keys it found no row at, and the runs of keys it has read
 * whole, where a key it has no row for has none.
 */
const makeCache = () => {
  const rows = new Map<string, string>();
  /** The keys of `rows`, in order. */
  let keys: Array<string> = [];
  const absent = new Set<string>();
  let whole: Array<Range> = [];
  let characters = 0;

  const indexOf = (key: string) => {
    let low = 0;
    let high = keys.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (compare(keys[middle]!, key) < 0) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const covers = (range: Range) =>
    whole.some(
      ({ from, to }) =>
        compare(from, range.from) <= 0 &&
        (to === undefined || (range.to !== undefined && compare(range.to, to) <= 0)),
    );
  const clear = () => {
    rows.clear();
    keys = [];
    absent.clear();
    whole = [];
    characters = 0;
  };
  const set = (key: string, value: string) => {
    const before = rows.get(key);
    if (before === undefined) {
      keys.splice(indexOf(key), 0, key);
      characters += key.length;
      if (absent.delete(key)) characters -= key.length;
    } else characters -= before.length;
    rows.set(key, value);
    characters += value.length;
  };
  const remove = (key: string) => {
    const before = rows.get(key);
    if (before !== undefined) {
      rows.delete(key);
      keys.splice(indexOf(key), 1);
      characters -= key.length + before.length;
    }
    // Outside a run read whole, the key is one known to have no row.
    if (!covers({ from: key, to: after(key) }) && !absent.has(key)) {
      absent.add(key);
      characters += key.length;
    }
  };
  return {
    /** The row at `key`: its value, `null` for none, `undefined` when it isn't known. */
    get: (key: string): string | null | undefined =>
      rows.get(key) ??
      (absent.has(key) || covers({ from: key, to: after(key) }) ? null : undefined),
    covers,
    /** The rows in `range`, in order: all of them, when the cache {@link covers} it. */
    list: (
      range: Range,
      /** Only the first rows, or the last. */
      take?: { readonly limit: number; readonly reverse: boolean },
    ): Array<[string, string]> => {
      const out: Array<[string, string]> = [];
      let since = indexOf(range.from);
      let until = range.to === undefined ? keys.length : indexOf(range.to);
      if (take?.reverse) since = Math.max(since, until - take.limit);
      else if (take !== undefined) until = Math.min(until, since + take.limit);
      for (let i = since; i < until; i++) out.push([keys[i]!, rows.get(keys[i]!)!]);
      return out;
    },
    set,
    remove,
    /** `range` was read whole, and these are its rows. */
    read: (range: Range, read: ReadonlyArray<readonly [string, string]>) => {
      const until = range.to === undefined ? keys.length : indexOf(range.to);
      for (const key of keys.splice(indexOf(range.from), until - indexOf(range.from))) {
        characters -= key.length + rows.get(key)!.length;
        rows.delete(key);
      }
      for (const key of absent) {
        if (within(key, range) && absent.delete(key)) characters -= key.length;
      }
      for (const [key, value] of read) set(key, value);
      // One run in place of every run it touches.
      let { from, to } = range;
      const apart: Array<Range> = [];
      for (const other of whole) {
        const touches =
          (to === undefined || compare(other.from, to) <= 0) &&
          (other.to === undefined || compare(from, other.to) <= 0);
        if (!touches) {
          apart.push(other);
          continue;
        }
        if (compare(other.from, from) < 0) from = other.from;
        if (to !== undefined && (other.to === undefined || compare(other.to, to) > 0)) {
          to = other.to;
        }
      }
      whole = [...apart, { from, to }].sort((a, b) => compare(a.from, b.from));
    },
    clear,
    /** Forget everything once it is more than an instance keeps. */
    trim: () => {
      if (characters > CACHE_CHARACTERS) clear();
    },
  };
};

/**
 * An object's storage for one entity id over the cluster's Postgres. Every
 * operation goes through the instance's input gate, as on Cloudflare. Each
 * row keeps when it was last written (`at`), for retention.
 *
 * The instance keeps what it reads and writes in memory, so a read it can
 * answer from there runs no statement. When it starts it reads the object's
 * last rows in one statement, which is all of a small object. Writes
 * commit in one statement each: a `put` or `delete` on its own, and
 * everything a `transaction` wrote when it ends, which is also when it
 * becomes visible to anything but the transaction.
 *
 * The input gate is this process's: a runner that stalled past its shard
 * lock and resumed still runs the instance while another runner runs it
 * too. So every commit also moves the object's version on from the one the
 * instance last saw, and writes nothing when another instance moved it
 * first: it fails with {@link ObjectFenced}, and the instance reads the
 * object again. An instance that has not committed for
 * `CONFIRM_MILLIS` asks the database for the version before it answers
 * anything, so one that was overtaken while it stalled answers nothing
 * from what it had in memory.
 */
export const objectStorage = (
  sql: SqlClient,
  object: string,
  gate: InputGateShape,
  options: ObjectStorageOptions = {},
): ObjectStorage => {
  const table = sql(TABLE);
  const cache = makeCache();
  /** The object's version as this instance last saw it; `undefined` before its first commit. */
  let version: string | undefined;
  let started = false;
  /** When the database last said the object was at `version`, and the time now. */
  let confirmed = 0;
  let now = 0;
  /** When each row a sweep may delete was written. */
  const ages = new Map<string, number>();
  const sweptAfter = (key: string) => {
    for (const { prefix, afterMillis } of options.swept?.() ?? []) {
      if (key.startsWith(prefix)) return afterMillis;
    }
    return undefined;
  };
  /** Counts the operations: a row read from the database in this one is as the database has it. */
  let operation = 0;
  /** The operation each row a sweep may delete was last read from the database in. */
  const readIn = new Map<string, number>();
  const keep = (key: string, value: string, at: number, read = false) => {
    cache.set(key, value);
    if (sweptAfter(key) === undefined) return;
    ages.set(key, at);
    if (read) readIn.set(key, operation);
  };
  const drop = (key: string) => {
    cache.remove(key);
    ages.delete(key);
    readIn.delete(key);
  };
  /** Whether a sweep may have deleted the row at `key` since the instance read it. */
  const maybeSwept = (key: string) => {
    const at = ages.get(key);
    const afterMillis = at === undefined ? undefined : sweptAfter(key);
    // Past its window, and not just read: the sweep has yet to reach a row still there.
    return afterMillis !== undefined && now - at! >= afterMillis && readIn.get(key) !== operation;
  };
  const writtenAt = (row: Row) => (row.at === null ? now : Number(row.at));
  /** What the open transaction wrote: a value, or `null` for a delete. */
  let writing: Map<string, string | null> | undefined;
  // One operation at a time: fibers of one call share the gate.
  const lock = Semaphore.makeUnsafe(1);
  const run = <A>(effect: Effect.Effect<A, unknown>) =>
    effect.pipe(Effect.orDie, lock.withPermits(1), gate.storage);

  const forget = () => {
    cache.clear();
    ages.clear();
    readIn.clear();
    version = undefined;
    started = false;
  };
  const fenced = Effect.suspend(() => {
    forget();
    return Effect.die(
      new ObjectFenced({
        message: `Another instance of ${object} committed since this one read it.`,
      }),
    );
  });

  /**
   * Read the object's version and its last rows; or, on an instance that
   * has them, make sure the version is one the database confirmed lately.
   */
  const start = Effect.gen(function* () {
    now = yield* Clock.currentTimeMillis;
    operation += 1;
    if (started) {
      if (now - confirmed <= CONFIRM_MILLIS && now >= confirmed) return;
      const [row] = yield* sql<{ value: string }>`SELECT value FROM ${table}
        WHERE object = ${object} AND key = ${VERSION_KEY}`;
      if (row?.value !== version) return yield* fenced;
      confirmed = now;
      return;
    }
    const rows = yield* sql<Row>`SELECT key, value, at FROM ${table}
      WHERE object = ${object} AND key = ${VERSION_KEY}
      UNION ALL
      (SELECT key, value, at FROM ${table}
        WHERE object = ${object} AND key <> ${VERSION_KEY}
        ORDER BY key DESC LIMIT ${PRELOAD_ROWS})`;
    cache.clear();
    ages.clear();
    readIn.clear();
    version = undefined;
    const read: Array<[string, string]> = [];
    for (const row of rows) {
      if (row.key === VERSION_KEY) version = row.value;
      else read.push([row.key, row.value]);
    }
    cache.read(
      { from: read.length < PRELOAD_ROWS ? "" : read[read.length - 1]![0], to: undefined },
      read,
    );
    for (const row of rows) if (row.key !== VERSION_KEY) keep(row.key, row.value, writtenAt(row));
    started = true;
    confirmed = now;
  });

  /** The row at `key` as the open transaction left it, then as the instance knows it. */
  const known = (key: string) => {
    const written = writing?.get(key);
    if (written !== undefined) return written;
    return maybeSwept(key) ? undefined : cache.get(key);
  };

  /** Read the rows at `keys` that aren't known. */
  const load = (keys: ReadonlyArray<string>) =>
    Effect.suspend(() => {
      const unknown = keys.filter((key) => known(key) === undefined);
      if (unknown.length === 0) return Effect.void;
      return sql<Row>`SELECT key, value, at FROM ${table}
        WHERE object = ${object} AND ${sql.in("key", unknown)}`.pipe(
        Effect.map((rows) => {
          const found = new Map(rows.map((row) => [row.key, row]));
          for (const key of unknown) {
            const row = found.get(key);
            if (row === undefined) drop(key);
            else keep(key, row.value, writtenAt(row), true);
          }
        }),
      );
    });

  /**
   * Write `writes` in one statement, if the object is still at the version
   * this instance last saw.
   */
  const commit = (writes: ReadonlyMap<string, string | null>) =>
    Effect.gen(function* () {
      if (writes.size === 0) return;
      yield* start;
      const puts: Record<string, string> = {};
      const deletes: Array<string> = [];
      for (const [key, value] of writes) {
        if (value === null) deletes.push(key);
        else puts[key] = value;
      }
      const at = yield* Clock.currentTimeMillis;
      const next = String(Number(version ?? 0) + 1);
      const [fence] = yield* sql<{ held: number }>`WITH fence AS (
          INSERT INTO ${table} (object, key, value, at)
          VALUES (${object}, ${VERSION_KEY}, ${next}, ${at})
          ON CONFLICT (object, key) DO UPDATE SET value = excluded.value, at = excluded.at
          WHERE ${table}.value = ${version ?? null}
          RETURNING 1
        ), gone AS (
          DELETE FROM ${table}
          WHERE object = ${object}
            AND key IN (SELECT json_array_elements_text(${JSON.stringify(deletes)}::json))
            AND EXISTS (SELECT 1 FROM fence)
        ), put AS (
          INSERT INTO ${table} (object, key, value, at)
          SELECT ${object}::text, entry.key, entry.value, ${at}::bigint
          FROM json_each_text(${JSON.stringify(puts)}::json) AS entry
          WHERE EXISTS (SELECT 1 FROM fence)
          ON CONFLICT (object, key) DO UPDATE SET value = excluded.value, at = excluded.at
        )
        SELECT count(*)::int AS held FROM fence`.pipe(
        // The statement may have committed: what is in memory can't be trusted.
        Effect.tapCause(() => Effect.sync(forget)),
      );
      if (fence?.held !== 1) return yield* fenced;
      version = next;
      confirmed = at;
      for (const [key, value] of writes) {
        if (value === null) drop(key);
        else keep(key, value, at);
      }
      cache.trim();
    });

  /** Write now, or with the open transaction. */
  const write = (writes: ReadonlyMap<string, string | null>) =>
    Effect.suspend(() => {
      if (writing === undefined) return commit(writes);
      for (const [key, value] of writes) writing.set(key, value);
      return Effect.void;
    });

  const list = (query: ListOptions) =>
    Effect.gen(function* () {
      yield* start;
      const limit = query.limit === undefined ? undefined : Math.max(0, query.limit | 0);
      const range = rangeOf(query);
      if (limit === 0 || (range !== undefined && isEmpty(range))) return [];
      // What the open transaction wrote in the range: over the rows read, and not instead.
      const written =
        writing === undefined
          ? []
          : [...writing].filter(([key]) =>
              range === undefined
                ? (!query.prefix || key.startsWith(query.prefix)) &&
                  (query.start === undefined || compare(key, query.start) >= 0) &&
                  (query.startAfter === undefined || compare(key, query.startAfter) > 0) &&
                  (query.end === undefined || compare(key, query.end) < 0)
                : within(key, range),
            );
      let rows: Array<[string, string]> | undefined;
      if (range !== undefined && cache.covers(range)) {
        rows = cache.list(
          range,
          limit === undefined || written.length > 0
            ? undefined
            : { limit, reverse: query.reverse === true },
        );
        // A row a sweep may have deleted: the database says which are left.
        if (rows.some(([key]) => maybeSwept(key))) rows = undefined;
      }
      if (rows === undefined) {
        // Each key written may hide one row read: read that many more.
        const take = limit === undefined ? undefined : limit + written.length;
        const read = yield* sql<Row>`SELECT key, value, at FROM ${table}
          WHERE object = ${object} AND key <> ${VERSION_KEY}
          ${query.prefix ? sql`AND starts_with(key, ${query.prefix})` : sql``}
          ${query.start !== undefined ? sql`AND key >= ${query.start}` : sql``}
          ${query.startAfter !== undefined ? sql`AND key > ${query.startAfter}` : sql``}
          ${query.end !== undefined ? sql`AND key < ${query.end}` : sql``}
          ${query.reverse ? sql`ORDER BY key DESC` : sql`ORDER BY key`}
          ${take !== undefined ? sql`LIMIT ${take}` : sql``}`;
        rows = read.map((row) => [row.key, row.value]);
        if (range === undefined) {
          // Nothing to say of the keys between them.
        } else if (take === undefined || rows.length < take) {
          cache.read(range, rows);
        } else {
          // Cut short: whole only as far as the last row read.
          const last = rows[rows.length - 1]![0];
          cache.read(
            query.reverse ? { from: last, to: range.to } : { from: range.from, to: after(last) },
            rows,
          );
        }
        for (const row of read) keep(row.key, row.value, writtenAt(row), true);
        if (query.reverse) rows.reverse();
      }
      if (written.length > 0) {
        const merged = new Map(rows);
        for (const [key, value] of written) {
          if (value === null) merged.delete(key);
          else merged.set(key, value);
        }
        rows = [...merged].sort(([a], [b]) => compare(a, b));
      }
      if (query.reverse) rows.reverse();
      cache.trim();
      return limit === undefined ? rows : rows.slice(0, limit);
    });

  return {
    get: <T>(key: string) =>
      run(
        Effect.gen(function* () {
          yield* start;
          yield* load([key]);
          const value = known(key);
          return value === null || value === undefined ? undefined : decode<T>(value);
        }),
      ),
    put: ((keyOrEntries: string | Record<string, unknown>, value?: unknown) =>
      run(
        write(
          new Map(
            typeof keyOrEntries === "string"
              ? [[keyOrEntries, encode(value)]]
              : Object.entries(keyOrEntries).map(([key, entry]) => [key, encode(entry)]),
          ),
        ),
      )) as ObjectStorage["put"],
    delete: ((keyOrKeys: string | ReadonlyArray<string>) =>
      run<number | boolean>(
        Effect.gen(function* () {
          const keys = typeof keyOrKeys === "string" ? [keyOrKeys] : keyOrKeys;
          yield* start;
          yield* load(keys);
          const there = [...new Set(keys)].filter((key) => typeof known(key) === "string");
          yield* write(new Map(there.map((key) => [key, null])));
          return typeof keyOrKeys === "string" ? there.length > 0 : there.length;
        }),
      )) as ObjectStorage["delete"],
    list: <T>(query: ListOptions = {}) =>
      run(
        Effect.map(
          list(query),
          (rows) => new Map(rows.map(([key, value]) => [key, decode<T>(value)])),
        ),
      ),
    // Held across the whole transaction, as Cloudflare's gate is: nothing
    // else on the instance reads what it has written before it commits.
    transaction: (effect) =>
      gate.exclusive(
        Effect.uninterruptibleMask((restore) =>
          Effect.suspend(() => {
            // Inside another: its writes join the outer one's, or are taken back.
            if (writing !== undefined) {
              const before = new Map(writing);
              return restore(effect).pipe(
                Effect.onExit((exit) =>
                  Effect.sync(() => {
                    if (Exit.isFailure(exit)) writing = before;
                  }),
                ),
              );
            }
            writing = new Map();
            return Effect.flatMap(Effect.exit(restore(effect)), (exit) => {
              const writes = writing!;
              writing = undefined;
              return Exit.isFailure(exit)
                ? exit
                : commit(writes).pipe(Effect.orDie, lock.withPermits(1), Effect.as(exit.value));
            });
          }),
        ),
      ) as never,
  };
};

/** Whether the storage table has everything this host needs. */
const isMigrated = (sql: SqlClient) =>
  sql<{ migrated: boolean }>`SELECT (
      EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = to_regclass(${TABLE}) AND attname = 'at' AND NOT attisdropped
      ) AND to_regclass(${`${TABLE}_at`}) IS NOT NULL
    ) AS migrated`.pipe(Effect.map(([row]) => row?.migrated === true));

/**
 * Create the storage table, or add what a newer host needs to it. Runners
 * start together, so one at a time: the others wait on the lock.
 *
 * A table that has everything gets no DDL: `ALTER TABLE` and `CREATE INDEX`
 * lock the table even when they change nothing, so every runner that starts
 * would wait for the open transactions of the others and hold their queries.
 */
export const migrate = (sql: SqlClient) =>
  Effect.gen(function* () {
    if (yield* isMigrated(sql)) return;
    yield* migrateLocked(sql);
  }).pipe(Effect.orDie);

/** The storage table is not there, or is older than this host: run `Runner.migrate` first. */
export class StorageNotMigrated extends Data.TaggedError("Cluster.StorageNotMigrated")<{
  readonly message: string;
}> {}

/**
 * For a runner that has no right to create tables: read-only, and fails
 * with {@link StorageNotMigrated} when the table is missing or older than
 * this host, instead of attempting DDL.
 */
export const verifyMigrated = (sql: SqlClient) =>
  Effect.gen(function* () {
    if (yield* isMigrated(sql)) return;
    return yield* new StorageNotMigrated({
      message:
        `The table ${TABLE} is missing or out of date, and this runner may not create tables. ` +
        "Run Runner.migrate, with a user that may, from the same version of the package.",
    });
  }).pipe(Effect.orDie);
const migrateLocked = (sql: SqlClient) =>
  sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`SELECT pg_advisory_xact_lock(hashtext(${TABLE}))`;
      yield* sql`CREATE TABLE IF NOT EXISTS ${sql(TABLE)} (
          object TEXT COLLATE "C" NOT NULL,
          key TEXT COLLATE "C" NOT NULL,
          value TEXT NOT NULL,
          at BIGINT,
          PRIMARY KEY (object, key)
        )`;
      // A table made by an earlier host: its rows have no time yet; the
      // first sweep gives them one.
      yield* sql`ALTER TABLE ${sql(TABLE)} ADD COLUMN IF NOT EXISTS at BIGINT`;
      yield* sql`CREATE INDEX IF NOT EXISTS ${sql(`${TABLE}_at`)} ON ${sql(TABLE)} (at)`;
    }),
  );
