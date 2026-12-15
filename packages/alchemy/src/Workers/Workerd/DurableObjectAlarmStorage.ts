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
   * column. Set by a read, never by the write that creates them, which a
   * transaction can roll back. Only `deleteAll` undoes it ({@link forgetAlarmTables}).
   */
  tablesReady: boolean;
  /** The `recurrence` column read as present. Set and undone as `tablesReady` is. */
  recurrenceColumn: boolean;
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
      recurrenceColumn: false,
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
  memo.recurrenceColumn = false;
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

/** How far ahead of now a wake sets the alarm: a new timestamp, as the one being acknowledged may hold now's. */
export const WAKE_AHEAD_MS = 1;

export const ensureAlarmTables = (storage: cf.DurableObjectStorage) =>
  Effect.sync(() => {
    const memo = memoOf(storage);
    if (memo.tablesReady) return;
    const hasVersion =
      storage.sql
        .exec<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'alchemy_alarm_schema'",
        )
        .toArray().length > 0;
    const version = hasVersion
      ? storage.sql
          .exec<{ version: number }>("SELECT version FROM alchemy_alarm_schema WHERE id = 1")
          .one().version
      : 0;
    if (version === SCHEMA_VERSION) {
      ensureRecurrenceColumn(storage);
      if (memo.recurrenceColumn) memo.tablesReady = true;
      return;
    }
    if (version !== 0 && version !== 1) {
      throw new UnsupportedAlarmSchemaVersion({
        version,
        supportedVersion: SCHEMA_VERSION,
      });
    }

    storage.transactionSync(() => {
      if (version === 0) {
        // Version 0 is the original, unversioned scheduleEvent schema.
        storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS alchemy_scheduled_events (
          id TEXT PRIMARY KEY,
          run_at INTEGER NOT NULL,
          repeat_ms INTEGER,
          payload TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_alchemy_scheduled_events_run_at
          ON alchemy_scheduled_events (run_at);
        CREATE TABLE alchemy_alarm_callbacks (
          callback TEXT NOT NULL,
          id TEXT NOT NULL,
          version TEXT NOT NULL,
          run_at INTEGER NOT NULL,
          payload TEXT NOT NULL,
          PRIMARY KEY (callback, id)
        );
        CREATE INDEX idx_alchemy_alarm_callbacks_run_at
          ON alchemy_alarm_callbacks (run_at, callback, id);
        CREATE TABLE IF NOT EXISTS alchemy_alarm_schema (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          version INTEGER NOT NULL
        );
        INSERT INTO alchemy_alarm_schema (id, version) VALUES (1, 1)
          ON CONFLICT (id) DO UPDATE SET version = excluded.version;
      `);
      }
      // Keep run_at as the indexed effective wake deadline. Existing rows have
      // no recoverable original deadline, so their current wake is the baseline.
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
  const memo = memoOf(storage);
  if (memo.recurrenceColumn) return;
  const columns = storage.sql
    .exec<{ name: string }>("SELECT name FROM pragma_table_info('alchemy_alarm_callbacks')")
    .toArray();
  // Cached only once seen: a transaction this runs in can roll the column back.
  if (columns.some((column) => column.name === "recurrence")) memo.recurrenceColumn = true;
  else storage.sql.exec("ALTER TABLE alchemy_alarm_callbacks ADD COLUMN recurrence TEXT");
};

/** When the storage's earliest job or `scheduleEvent` row is due; `null` when it has none. */
export const earliestJob = (storage: cf.DurableObjectStorage) =>
  storage.sql
    .exec<{ run_at: number | null }>(`
        SELECT MIN(run_at) AS run_at FROM (
          SELECT MIN(run_at) AS run_at FROM alchemy_scheduled_events
          UNION ALL
          SELECT MIN(run_at) AS run_at FROM alchemy_alarm_callbacks
        )
      `)
    .one().run_at;

// Both schedulers share the Durable Object's single native alarm. Inside a
// transaction, workerd defers the native wake to commit and rolls it back
// with the transaction. A wake has no row to find here, so while one is owed
// the alarm stays due now.
export const reconcileDurableObjectAlarm = (storage: cf.DurableObjectStorage) =>
  Effect.gen(function* () {
    const scheduled = yield* Effect.sync(() => earliestJob(storage));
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
