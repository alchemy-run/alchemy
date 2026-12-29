import type * as cf from "@cloudflare/workers-types";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

const SCHEMA_VERSION = 2;

export class UnsupportedAlarmSchemaVersion extends Data.TaggedError(
  "UnsupportedAlarmSchemaVersion",
)<{
  readonly version: number;
  readonly supportedVersion: number;
}> {}

/**
 * What one instance remembers of its storage's alarm state, to spare reading
 * it again on every schedule and alarm.
 *
 * Nothing here is the record of anything: the tables, the job rows and the
 * native alarm are. Each field is either something a read saw that only the
 * functions below can change, or a wake this instance was asked for, which
 * the native alarm it set also remembers. An instance that dies loses the
 * memo and nothing else: the next reads the storage again.
 */
interface AlarmMemo {
  /**
   * The tables read as being at the current schema, with the recurrence
   * column. Only while `changed` is unset; undone when they go: by
   * `deleteAll` ({@link forgetAlarmTables}), or once they are empty
   * ({@link dropEmptyAlarmTables}).
   */
  tablesReady: boolean;
  /** The storage read as having no tables, so an alarm needn't look again. As `tablesReady`. */
  tablesAbsent: boolean;
  /**
   * This instance created, altered or dropped the tables. The transaction it
   * did that in can roll back, before or after a read that saw it, so from
   * then on what it reads of them is good for that read only.
   */
  changed: boolean;
  /** How often this instance created the tables: see {@link dropEmptyAlarmTables}. */
  created: number;
  /** An alarm is running due jobs, whose rows it reads and writes: the tables stay. */
  running: boolean;
  /**
   * The `scheduleEvent` table read as empty, so an alarm needn't look for
   * rows no handler would process. Undone when `scheduleEvent` writes one
   * ({@link legacyEventWritten}).
   */
  noLegacyEvents: boolean;
  /**
   * Whether a wake's handlers are owed a run, which re-arming for a job
   * must not put off: a wake keeps no row, so the alarm it set is its only
   * record. `true` once this instance is asked for one, `false` once its
   * alarm runs them. `undefined` while it can't tell: an instance that
   * starts may find the alarm set for a wake an earlier one didn't live to
   * run, and looks the first time it re-arms ({@link instanceStarting}).
   */
  wakeOwed: boolean | undefined;
}

/**
 * Each storage's {@link AlarmMemo}. Keyed by the storage object, which an
 * instance has one of for its whole life: the memo is that instance's alone,
 * and is collected with it. Reached only through the functions below.
 */
const memos = new WeakMap<cf.DurableObjectStorage, AlarmMemo>();
const memoOf = (storage: cf.DurableObjectStorage) => {
  let memo = memos.get(storage);
  if (memo === undefined) {
    memo = {
      tablesReady: false,
      tablesAbsent: false,
      changed: false,
      created: 0,
      running: false,
      noLegacyEvents: false,
      wakeOwed: false,
    };
    memos.set(storage, memo);
  }
  return memo;
};

/** The storage's tables are gone (`deleteAll`): the next schedule creates them again. */
export const forgetAlarmTables = (storage: cf.DurableObjectStorage) => {
  const memo = memoOf(storage);
  memo.tablesReady = false;
  memo.tablesAbsent = false;
  memo.noLegacyEvents = false;
};

/** Whether the `scheduleEvent` table read as empty, with no row written since. */
export const hasNoLegacyEvents = (storage: cf.DurableObjectStorage) =>
  memoOf(storage).noLegacyEvents;

/** The `scheduleEvent` table read as empty. */
export const sawNoLegacyEvents = (storage: cf.DurableObjectStorage) => {
  memoOf(storage).noLegacyEvents = true;
};

/** `scheduleEvent` is writing a row: the next alarm looks again. */
export const legacyEventWritten = (storage: cf.DurableObjectStorage) => {
  memoOf(storage).noLegacyEvents = false;
};

/**
 * An instance is starting: the alarm it finds set may be for a wake an
 * earlier instance was asked for.
 */
export const instanceStarting = (storage: cf.DurableObjectStorage) => {
  memos.delete(storage);
  memoOf(storage).wakeOwed = undefined;
};

/** The instance registered no wake: none was ever asked for, so none is owed. */
export const withoutWakes = (storage: cf.DurableObjectStorage) => {
  memoOf(storage).wakeOwed = false;
};

/** A wake was asked for: its handlers are owed a run. */
export const wakeAsked = (storage: cf.DurableObjectStorage) => {
  memoOf(storage).wakeOwed = true;
};

/** The alarm is about to run the wakes' handlers: one asked for from here on is owed again. */
export const wakesRunning = (storage: cf.DurableObjectStorage) => {
  memoOf(storage).wakeOwed = false;
};

/** Whether a wake's handlers are owed a run, as far as this instance was asked for one. */
export const wakeOwed = (storage: cf.DurableObjectStorage) => memoOf(storage).wakeOwed === true;

/** An alarm starts running due jobs: the tables stay until {@link jobsRan}. */
export const jobsRunning = (storage: cf.DurableObjectStorage) => {
  memoOf(storage).running = true;
};

/** The alarm is done with the rows of its jobs. */
export const jobsRan = (storage: cf.DurableObjectStorage) => {
  memoOf(storage).running = false;
};

/** How far ahead of now a wake sets the alarm: a new timestamp, as the one being acknowledged may hold now's. */
export const WAKE_AHEAD_MS = 1;

const EVENTS = "alchemy_scheduled_events";
const CALLBACKS = "alchemy_alarm_callbacks";
const SCHEMA = "alchemy_alarm_schema";

/** Which of the scheduler's tables the storage has. */
const tablesIn = (storage: cf.DurableObjectStorage) =>
  new Set(
    storage.sql
      .exec<{ name: string }>(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('${EVENTS}', '${CALLBACKS}', '${SCHEMA}')`,
      )
      .toArray()
      .map(({ name }) => name),
  );

/** The schema's version; 0 for the original, unversioned `scheduleEvent` table. */
const versionIn = (storage: cf.DurableObjectStorage, tables: ReadonlySet<string>) =>
  tables.has(SCHEMA)
    ? storage.sql.exec<{ version: number }>(`SELECT version FROM ${SCHEMA} WHERE id = 1`).one()
        .version
    : 0;

/**
 * Whether the storage has any jobs' tables, brought to the current schema if
 * it does. They exist only while something is scheduled: SQLite gives each
 * table and index a page of its own, 4 KB even when it is empty, which an
 * object with nothing scheduled would keep for good.
 */
export const hasAlarmTables = (storage: cf.DurableObjectStorage) =>
  Effect.suspend(() => {
    const memo = memoOf(storage);
    if (memo.tablesReady) return Effect.succeed(true);
    if (memo.tablesAbsent) return Effect.succeed(false);
    if (tablesIn(storage).size === 0) {
      memo.tablesAbsent = !memo.changed;
      return Effect.succeed(false);
    }
    return Effect.as(ensureAlarmTables(storage), true);
  });

/**
 * Drop the tables once nothing is scheduled, which frees their pages. An
 * instance that has had to create them twice schedules often, and keeps them
 * from then on: each creation writes about ten rows. The next instance drops
 * them again. Tables at a schema this code doesn't know are left alone.
 */
export const dropEmptyAlarmTables = (storage: cf.DurableObjectStorage) => {
  const memo = memoOf(storage);
  if (memo.running || memo.tablesAbsent || memo.created > 1) return;
  const tables = tablesIn(storage);
  if (tables.size === 0) return;
  if (versionIn(storage, tables) > SCHEMA_VERSION) return;
  for (const table of [EVENTS, CALLBACKS]) {
    if (!tables.has(table)) continue;
    if (storage.sql.exec(`SELECT 1 FROM ${table} LIMIT 1`).toArray().length > 0) return;
  }
  memo.changed = true;
  try {
    storage.transactionSync(() => {
      for (const table of tables) storage.sql.exec(`DROP TABLE ${table}`);
    });
    forgetAlarmTables(storage);
  } catch {
    // SQLite drops no table while the object's own code has a cursor open.
    // They are still there, empty: the next look drops them.
  }
};

/**
 * An instance starts: drop the empty tables an earlier release left in every
 * object that ever had an alarm (28 KB each). `keep` says whether to leave
 * them, asked only when there are any.
 */
export const reclaimAlarmTables = (storage: cf.DurableObjectStorage, keep: () => boolean) => {
  if (tablesIn(storage).size === 0) memoOf(storage).tablesAbsent = true;
  else if (!keep()) dropEmptyAlarmTables(storage);
};

/** Create the tables, or bring them to the current schema: a job is about to be written. */
export const ensureAlarmTables = (storage: cf.DurableObjectStorage) =>
  Effect.sync(() => {
    const memo = memoOf(storage);
    if (memo.tablesReady) return;
    const tables = tablesIn(storage);
    const version = versionIn(storage, tables);
    if (version === SCHEMA_VERSION) {
      ensureRecurrenceColumn(storage);
      memo.tablesReady = !memo.changed;
      return;
    }
    if (version !== 0 && version !== 1) {
      throw new UnsupportedAlarmSchemaVersion({
        version,
        supportedVersion: SCHEMA_VERSION,
      });
    }

    memo.tablesAbsent = false;
    memo.changed = true;
    if (tables.size === 0) memo.created += 1;
    storage.transactionSync(() => {
      if (version === 0) {
        // Version 0 is the original, unversioned scheduleEvent schema. A table
        // `WITHOUT ROWID` is one page, where a key of its own takes another,
        // and is written once per row.
        storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS alchemy_scheduled_events (
          id TEXT PRIMARY KEY,
          run_at INTEGER NOT NULL,
          repeat_ms INTEGER,
          payload TEXT NOT NULL
        ) WITHOUT ROWID;
        CREATE TABLE alchemy_alarm_callbacks (
          callback TEXT NOT NULL,
          id TEXT NOT NULL,
          version TEXT NOT NULL,
          run_at INTEGER NOT NULL,
          payload TEXT NOT NULL,
          scheduled_at INTEGER NOT NULL DEFAULT 0,
          retry_at INTEGER,
          attempts INTEGER NOT NULL DEFAULT 0,
          parked INTEGER NOT NULL DEFAULT 0,
          progress INTEGER NOT NULL DEFAULT -1,
          recurrence TEXT,
          PRIMARY KEY (callback, id)
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS alchemy_alarm_schema (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          version INTEGER NOT NULL
        );
        INSERT INTO alchemy_alarm_schema (id, version) VALUES (1, 2)
          ON CONFLICT (id) DO UPDATE SET version = excluded.version;
      `);
        return;
      }
      // Keep run_at as the effective wake deadline. Existing rows have no
      // recoverable original deadline, so their current wake is the baseline.
      storage.sql.exec(`
        ALTER TABLE alchemy_alarm_callbacks ADD COLUMN scheduled_at INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE alchemy_alarm_callbacks ADD COLUMN retry_at INTEGER;
        ALTER TABLE alchemy_alarm_callbacks ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE alchemy_alarm_callbacks ADD COLUMN parked INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE alchemy_alarm_callbacks ADD COLUMN progress INTEGER NOT NULL DEFAULT -1;
        UPDATE alchemy_alarm_callbacks SET scheduled_at = run_at;
        UPDATE alchemy_alarm_schema SET version = 2 WHERE id = 1;
      `);
      ensureRecurrenceColumn(storage);
    });
  });

/**
 * A recurring job's schedule, added without a version bump: releases that
 * predate it read and write these rows unchanged, so rolling back never fails
 * on the table. Their recurring jobs run once more and stop. The column holds
 * the row version it was written with, so a job an older release replaced
 * doesn't turn recurring again after rolling forward.
 */
const ensureRecurrenceColumn = (storage: cf.DurableObjectStorage) => {
  const columns = storage.sql
    .exec<{ name: string }>("SELECT name FROM pragma_table_info('alchemy_alarm_callbacks')")
    .toArray();
  if (columns.some((column) => column.name === "recurrence")) return;
  memoOf(storage).changed = true;
  storage.sql.exec("ALTER TABLE alchemy_alarm_callbacks ADD COLUMN recurrence TEXT");
};

/**
 * Rows a table holds before it gets an index by due time: below it, reading
 * them all to find the earliest costs less than an index's page and the
 * second write of every row.
 */
const INDEX_AFTER_ROWS = 64;

/**
 * When the storage's earliest job or `scheduleEvent` row is due; `null` when
 * it has none. `index` lets it index a table grown past {@link INDEX_AFTER_ROWS}:
 * only from a transaction that writes.
 */
export const earliestJob = (storage: cf.DurableObjectStorage, index = false) =>
  Effect.map(hasAlarmTables(storage), (tables) => {
    if (!tables) return null;
    let earliest: number | null = null;
    for (const table of [EVENTS, CALLBACKS]) {
      const cursor = storage.sql.exec<{ run_at: number | null }>(
        `SELECT MIN(run_at) AS run_at FROM ${table}`,
      );
      const { run_at: at } = cursor.one();
      if (at !== null && (earliest === null || at < earliest)) earliest = at;
      if (index && cursor.rowsRead > INDEX_AFTER_ROWS) {
        storage.sql.exec(`CREATE INDEX IF NOT EXISTS idx_${table}_run_at ON ${table} (run_at)`);
      }
    }
    return earliest;
  });

// Both schedulers share the Durable Object's single native alarm. Inside a
// transaction, workerd defers the native wake to commit and rolls it back
// with the transaction. A wake has no row to find here, so while one is owed
// the alarm stays due now. With nothing scheduled the tables go too, in the
// transaction that removed the last job.
export const reconcileDurableObjectAlarm = (storage: cf.DurableObjectStorage) =>
  Effect.gen(function* () {
    const scheduled = yield* earliestJob(storage, true);
    if (scheduled === null) yield* Effect.sync(() => dropEmptyAlarmTables(storage));
    const now = yield* Clock.currentTimeMillis;
    const memo = memoOf(storage);
    if (memo.wakeOwed === undefined) {
      // The instance's first re-arm. A wake sets the alarm for now, so an
      // alarm found due already may be an earlier instance's wake: owed,
      // until the alarm runs the wakes. One set for later is a job's.
      const current = yield* Effect.promise(() => storage.getAlarm());
      memo.wakeOwed = current !== null && current <= now + WAKE_AHEAD_MS;
    }
    const next = memo.wakeOwed ? now : scheduled;
    // A continuation must use a new timestamp, not the alarm currently being acknowledged.
    yield* Effect.promise(() =>
      next === null ? storage.deleteAlarm() : storage.setAlarm(Math.max(next, now + 1)),
    );
  });
