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
 * Storages whose tables were seen at the current schema, with the recurrence
 * column: every schedule and alarm checks, so each storage looks once.
 * Cached only once seen, as `withRecurrence` is: a transaction that creates
 * the tables can roll them back. `deleteAll` drops the tables, and forgets
 * the storage (see {@link forgetAlarmTables}).
 */
const ready = new WeakSet<cf.DurableObjectStorage>();

/** The storage's tables are gone (`deleteAll`): the next schedule creates them again. */
export const forgetAlarmTables = (storage: cf.DurableObjectStorage) => {
  ready.delete(storage);
  withRecurrence.delete(storage);
  withoutLegacyEvents.delete(storage);
  jobsDueAt.delete(storage);
};

/**
 * Storages whose `scheduleEvent` table read as empty. Every alarm checks it,
 * so each storage looks once, until `scheduleEvent` writes a row (see
 * {@link mayHaveLegacyEvents}).
 */
export const withoutLegacyEvents = new WeakSet<cf.DurableObjectStorage>();

/** `scheduleEvent` wrote a row: the next alarm looks again. */
export const mayHaveLegacyEvents = (storage: cf.DurableObjectStorage) => {
  withoutLegacyEvents.delete(storage);
  jobsDueAt.delete(storage);
};

export const ensureAlarmTables = (storage: cf.DurableObjectStorage) =>
  Effect.sync(() => {
    if (ready.has(storage)) return;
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
      if (withRecurrence.has(storage)) ready.add(storage);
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
const withRecurrence = new WeakSet<cf.DurableObjectStorage>();
const ensureRecurrenceColumn = (storage: cf.DurableObjectStorage) => {
  if (withRecurrence.has(storage)) return;
  const columns = storage.sql
    .exec<{ name: string }>("SELECT name FROM pragma_table_info('alchemy_alarm_callbacks')")
    .toArray();
  // Cached only once seen: a transaction this runs in can roll the column back.
  if (columns.some((column) => column.name === "recurrence")) withRecurrence.add(storage);
  else storage.sql.exec("ALTER TABLE alchemy_alarm_callbacks ADD COLUMN recurrence TEXT");
};

/**
 * Storages woken (a `Wake`) since their alarm last ran its wakes. The wake
 * armed the native alarm for now; re-arming for the earliest job must not
 * put it off, so a storage here is due now. Held in memory: a wake whose
 * instance dies keeps the native alarm it set, which nothing re-armed later.
 */
export const pendingWakes = new WeakSet<cf.DurableObjectStorage>();

/**
 * When a storage's earliest job or `scheduleEvent` row is due (`null`: none),
 * as an alarm pass found it once it committed. Every write of a job re-arms,
 * and every re-arm forgets it, so until then a pass of wakes alone needn't
 * look for due jobs, and re-arms for this time with no query.
 */
export const jobsDueAt = new WeakMap<cf.DurableObjectStorage, number | null>();

// Both schedulers share the Durable Object's single native alarm. Inside a
// transaction, workerd defers the native wake to commit and rolls it back
// with the transaction.
export const reconcileDurableObjectAlarm = (storage: cf.DurableObjectStorage) =>
  Effect.gen(function* () {
    const scheduled = yield* Effect.sync(
      () =>
        storage.sql
          .exec<{ run_at: number | null }>(`
        SELECT MIN(run_at) AS run_at FROM (
          SELECT MIN(run_at) AS run_at FROM alchemy_scheduled_events
          UNION ALL
          SELECT MIN(run_at) AS run_at FROM alchemy_alarm_callbacks
        )
      `)
          .one().run_at,
    );
    const now = yield* Clock.currentTimeMillis;
    // Maybe inside a transaction that rolls back: the pass sets it once committed.
    jobsDueAt.delete(storage);
    const next = pendingWakes.has(storage) ? Math.min(scheduled ?? now, now) : scheduled;
    // A continuation must use a new timestamp, not the alarm currently being acknowledged.
    yield* Effect.promise(() =>
      next === null ? storage.deleteAlarm() : storage.setAlarm(Math.max(next, now + 1)),
    );
    return scheduled;
  });
