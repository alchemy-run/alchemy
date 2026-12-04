/**
 * Pi Durable's SQLite database on Bun's own `bun:sqlite`. Pi ships the
 * same adapter for Node's `node:sqlite`, which Bun does not have; this one
 * keeps to that one's behavior: one connection, operations in call order, a
 * transaction that holds every other operation back until it ends.
 *
 * @module
 */
import type { SqliteDatabase, SqliteExecutor, SqliteValue } from "@earendil-works/chord/sqlite";

/** The part of a `bun:sqlite` statement this adapter uses. */
interface BunStatement {
  run(...params: Array<SqliteValue>): { readonly changes: number };
  get(...params: Array<SqliteValue>): unknown;
  all(...params: Array<SqliteValue>): Array<unknown>;
}

/** The part of a `bun:sqlite` database this adapter uses. */
interface BunDatabase {
  exec(sql: string): void;
  /** A prepared statement, cached by its SQL text. */
  query(sql: string): BunStatement;
  close(): void;
}

/** As Pi's Node adapter sets them. */
const BUSY_TIMEOUT_MS = 5_000;
const WAL_AUTO_CHECKPOINT_PAGES = 1_000;

/** Whether this process is Bun, which has `bun:sqlite` and no `node:sqlite`. */
export const isBun = (): boolean => typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";

const executor = (database: BunDatabase, check: () => void): SqliteExecutor => ({
  exec: async (sql) => {
    check();
    database.exec(sql);
  },
  run: async (sql, ...params) => {
    check();
    database.query(sql).run(...params);
  },
  runCounted: async (sql, ...params) => {
    check();
    return Number(database.query(sql).run(...params).changes);
  },
  get: async <T extends object>(sql: string, ...params: Array<SqliteValue>) => {
    check();
    // Bun answers `null` for no row.
    return (database.query(sql).get(...params) ?? undefined) as T | undefined;
  },
  all: async <T extends object>(sql: string, ...params: Array<SqliteValue>) => {
    check();
    return database.query(sql).all(...params) as Array<T>;
  },
});

/** Open, or create, a SQLite file with `bun:sqlite`, as the database Pi's storage runs on. */
export const openBunSqliteDatabase = async (path: string): Promise<SqliteDatabase> => {
  // Named out of a bundler's sight: only Bun has the module, and a bundle
  // for another runtime must not try to resolve it.
  const module = "bun:sqlite";
  const [{ Database }, { mkdir }, { dirname }] = await Promise.all([
    import(module) as Promise<{
      Database: new (path: string, options: { create: boolean }) => BunDatabase;
    }>,
    import("node:fs/promises"),
    import("node:path"),
  ]);
  if (path !== ":memory:") await mkdir(dirname(path), { recursive: true });
  const database = new Database(path, { create: true });
  database.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  database.exec("PRAGMA journal_mode = WAL");
  database.exec("PRAGMA synchronous = NORMAL");
  database.exec(`PRAGMA wal_autocheckpoint = ${WAL_AUTO_CHECKPOINT_PAGES}`);

  let closed = false;
  // Every operation waits for the one before it, so a transaction's
  // statements are never interleaved with another caller's.
  let tail: Promise<unknown> = Promise.resolve();
  const inOrder = <T>(operation: () => Promise<T>): Promise<T> => {
    const next = tail.then(operation);
    tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
  const direct = executor(database, () => undefined);
  return {
    exec: (sql) => inOrder(() => direct.exec(sql)),
    run: (sql, ...params) => inOrder(() => direct.run(sql, ...params)),
    runCounted: (sql, ...params) => inOrder(() => direct.runCounted(sql, ...params)),
    get: (sql, ...params) => inOrder(() => direct.get(sql, ...params)),
    all: (sql, ...params) => inOrder(() => direct.all(sql, ...params)),
    transaction: (callback) =>
      inOrder(async () => {
        database.exec("BEGIN IMMEDIATE");
        const scope = { active: true };
        const handle = executor(database, () => {
          // Pi's storage contract is promises: a stale handle rejects, as on Node.
          if (!scope.active) throw new Error("SQLite transaction handle is no longer active");
        });
        try {
          const result = await callback(handle);
          scope.active = false;
          database.exec("COMMIT");
          return result;
        } catch (error) {
          scope.active = false;
          try {
            database.exec("ROLLBACK");
          } catch (rollbackError) {
            throw new AggregateError(
              [error, rollbackError],
              "SQLite transaction failed and rollback failed",
            );
          }
          throw error;
        }
      }),
    close: () =>
      inOrder(async () => {
        if (closed) return;
        closed = true;
        try {
          database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
        } finally {
          database.close();
        }
      }),
  };
};
