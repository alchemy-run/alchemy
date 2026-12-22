import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Random from "effect/Random";
import * as Schedule from "effect/Schedule";
import type { Connection, ConnectionOptions } from "mysql2/promise";
import type { Client, ClientConfig } from "pg";
import type { ConnectionConfiguration } from "tedious";
import { importMySql } from "../MySQLDriver.ts";
import { importPg } from "../PostgresDriver.ts";
import { importTedious } from "../TsqlDriver.ts";
import { MigrationError, type MigrationDialect, type SqlExecutor } from "./Format.ts";
import { makeMySQLMigrationExecutor } from "./MySQLExecutor.ts";
import { makePgMigrationExecutor } from "./PgExecutor.ts";
import { makeTsqlMigrationExecutor } from "./TsqlExecutor.ts";
import { inlineSqlParams } from "./Utils.ts";

const describeCause = (cause: unknown): string => {
  if (typeof cause === "object" && cause !== null) {
    const { message, _tag } = cause as { message?: unknown; _tag?: unknown };
    if (typeof message === "string" && message.length > 0) return message;
    if (typeof _tag === "string") return _tag;
  }
  return String(cause);
};

/**
 * Wrap any failure from a migration transport as a {@link MigrationError}
 * that names what failed: `Effect.mapError(migrationError("executeSql on app"))`.
 */
export const migrationError =
  (context: string) =>
  (cause: unknown): MigrationError =>
    new MigrationError({ message: `${context} failed: ${describeCause(cause)}`, cause });

/**
 * Open a `pg` client for the scope of `use`; it always closes afterwards,
 * including when `connect` itself fails. `config` goes to
 * `new Client(config)` unchanged — a connection string, TLS options, or a
 * `stream` the provider already connected (the Cloud SQL connector).
 * Prefer {@link withPgExecutor}; use this when the provider runs its own
 * executor over the client (DSQL) or plain SQL (`importFiles`).
 */
export interface ConnectOptions {
  /**
   * Retry the connect — never `use` — while this holds for the driver's
   * error, e.g. DNS that hasn't propagated for a just-created host.
   */
  readonly retryConnect?: {
    readonly while: (cause: unknown) => boolean;
    readonly times: number;
    readonly interval: Duration.Input;
  };
  /** Rewrite a connect failure that survived the retry, e.g. to add a hint. */
  readonly onConnectFailure?: (error: MigrationError) => MigrationError;
}

const retryingConnect = <A>(
  connect: Effect.Effect<A, MigrationError>,
  options: ConnectOptions | undefined,
): Effect.Effect<A, MigrationError> => {
  const retry = options?.retryConnect;
  const retried = retry
    ? connect.pipe(
        Effect.retry({
          while: (error) => retry.while(error.cause),
          schedule: Schedule.spaced(retry.interval),
          times: retry.times,
        }),
      )
    : connect;
  const rewrite = options?.onConnectFailure;
  return rewrite ? retried.pipe(Effect.mapError(rewrite)) : retried;
};

export const withPgClient = <A, E, R>(
  config: ClientConfig,
  use: (client: Client) => Effect.Effect<A, E, R>,
  options?: ConnectOptions,
): Effect.Effect<A, MigrationError | E, R> =>
  Effect.acquireUseRelease(
    retryingConnect(
      Effect.tryPromise({
        try: async () => {
          const { Client } = await importPg();
          const client = new Client(config);
          // pg reports idle socket failures as events; the next query fails
          // through the error channel instead of crashing the process.
          client.on("error", () => {});
          try {
            await client.connect();
          } catch (error) {
            await client.end().catch(() => {});
            throw error;
          }
          return client;
        },
        catch: migrationError(`Connecting to postgres${config.host ? ` at ${config.host}` : ""}`),
      }),
      options,
    ),
    use,
    (client) => Effect.promise(() => client.end().catch(() => {})),
  );

/** {@link withPgClient} handing over the client as a {@link SqlExecutor}. */
export const withPgExecutor = <A, E, R>(
  config: ClientConfig,
  use: (executor: SqlExecutor) => Effect.Effect<A, E, R>,
  options?: ConnectOptions,
): Effect.Effect<A, MigrationError | E, R> =>
  withPgClient(config, (client) => use(makePgMigrationExecutor(client)), options);

/**
 * Open a `mysql2` connection for the scope of `use`; it always closes
 * afterwards. `config` goes to `createConnection(config)` unchanged.
 * Prefer {@link withMySqlExecutor}.
 */
export const withMySqlConnection = <A, E, R>(
  config: ConnectionOptions,
  use: (connection: Connection) => Effect.Effect<A, E, R>,
  options?: ConnectOptions,
): Effect.Effect<A, MigrationError | E, R> =>
  Effect.acquireUseRelease(
    retryingConnect(
      Effect.tryPromise({
        try: async () => {
          const { createConnection } = await importMySql();
          return createConnection(config);
        },
        catch: migrationError(`Connecting to mysql${config.host ? ` at ${config.host}` : ""}`),
      }),
      options,
    ),
    use,
    (connection) => Effect.promise(() => connection.end().catch(() => {})),
  );

/** {@link withMySqlConnection} handing over the connection as a {@link SqlExecutor}. */
export const withMySqlExecutor = <A, E, R>(
  config: ConnectionOptions,
  use: (executor: SqlExecutor) => Effect.Effect<A, E, R>,
  options?: ConnectOptions,
): Effect.Effect<A, MigrationError | E, R> =>
  withMySqlConnection(config, (connection) => use(makeMySQLMigrationExecutor(connection)), options);

/**
 * Open a `tedious` connection to SQL Server or Azure SQL for the scope of
 * `use` and hand it over as a {@link SqlExecutor}; it always closes
 * afterwards. `config` goes to `new Connection(config)` with
 * `rowCollectionOnRequestCompletion` forced on. Authenticate with a SQL
 * login (`authentication: { type: "default", … }`) or an Entra access token
 * (`type: "azure-active-directory-access-token"`).
 */
export const withTsqlExecutor = <A, E, R>(
  config: ConnectionConfiguration,
  use: (executor: SqlExecutor) => Effect.Effect<A, E, R>,
  options?: ConnectOptions,
): Effect.Effect<A, MigrationError | E, R> =>
  Effect.acquireUseRelease(
    retryingConnect(
      Effect.tryPromise({
        try: async () => {
          const tedious = await importTedious();
          const connection = new tedious.Connection({
            ...config,
            options: { ...config.options, rowCollectionOnRequestCompletion: true },
          });
          await new Promise<void>((resolve, reject) => {
            connection.connect((error) => (error ? reject(error) : resolve()));
          });
          return { connection, Request: tedious.Request };
        },
        catch: migrationError(
          `Connecting to SQL Server${config.server ? ` at ${config.server}` : ""}`,
        ),
      }),
      options,
    ),
    ({ connection, Request }) => use(makeTsqlMigrationExecutor(connection, Request)),
    ({ connection }) => Effect.sync(() => connection.close()),
  );

export type Rows = Array<Record<string, unknown>>;

/** Each statement ends with exactly one `;`, so several share one request. */
const terminated = (statement: string, dialect: MigrationDialect) => {
  // A SurrealQL migration keeps its comments: one that ends the statement must
  // not swallow the `;`. SurrealDB ignores an empty statement.
  if (dialect === "surrealql") return `${statement}\n;`;
  const trimmed = statement.trim();
  return trimmed.endsWith(";") ? trimmed : `${trimmed};`;
};

/**
 * SurrealDB can refuse every transaction in a conflict, not just the later one.
 * On Earth an index build takes most of a second, and two deploys that build
 * one at the same time both fail, as when both create the history table. Each
 * wait is picked from the whole interval: with near-equal waits, two deploys
 * kept meeting for up to 20 seconds.
 */
const resendConflicts = {
  while: (error: MigrationError) => error.conflict === true,
  schedule: Schedule.exponential("500 millis").pipe(
    Schedule.modifyDelay(({ duration }) =>
      Effect.map(Random.next, (random) =>
        Duration.times(Duration.min(duration, Duration.seconds(8)), random),
      ),
    ),
  ),
  times: 8,
};

/**
 * A {@link SqlExecutor} over an API that runs a SQL string and returns rows —
 * the Cloud SQL and AlloyDB Data APIs, or any HTTP SQL endpoint. The provider
 * supplies only `execute`, which must fail when the database reports an
 * error (Data APIs return SQL errors inside a 200). Params are inlined, since
 * these APIs bind none. For SurrealQL, `execute` marks a `TransactionConflict`
 * with `conflict: true`, and the batch is sent again.
 *
 * `batch` sets how a migration and its bookkeeping row commit together:
 * - `"transaction"` — one request wrapped in `BEGIN`/`COMMIT`
 *   (`START TRANSACTION` on MySQL).
 * - `"atomic"` — one request the API already commits as a unit. Not for
 *   SurrealQL: SurrealDB commits each statement of a request on its own.
 */
export const makeStatementExecutor = (
  options: {
    execute: (sql: string) => Effect.Effect<Rows, MigrationError>;
  } & (
    | { dialect: Exclude<MigrationDialect, "surrealql">; batch: "transaction" | "atomic" }
    | { dialect: "surrealql"; batch: "transaction" }
  ),
): SqlExecutor => ({
  dialect: options.dialect,
  query: (sql, params) => options.execute(inlineSqlParams(sql, params ?? [], options.dialect)),
  batch: (statements) => {
    const body = statements.map((statement) => terminated(statement, options.dialect));
    const sent = options
      .execute(
        (options.batch === "transaction"
          ? [
              options.dialect === "mysql"
                ? "START TRANSACTION;"
                : options.dialect === "tsql"
                  ? "BEGIN TRANSACTION;"
                  : "BEGIN;",
              ...body,
              "COMMIT;",
            ]
          : body
        ).join("\n"),
      )
      .pipe(Effect.asVoid);
    return options.dialect === "surrealql" ? sent.pipe(Effect.retry(resendConflicts)) : sent;
  },
});

/**
 * Rows keyed by column name from the `columns` + `rows[].values[]` shape the
 * GCP Data APIs return; `nullValue` cells become `null`.
 */
export const rowsFromCells = (
  columns: ReadonlyArray<{ readonly name?: string }> | undefined,
  rows:
    | ReadonlyArray<{
        readonly values?: ReadonlyArray<{ readonly value?: string; readonly nullValue?: boolean }>;
      }>
    | undefined,
): Rows => {
  const names = (columns ?? []).map((column) => column.name ?? "");
  return (rows ?? []).map((row) =>
    Object.fromEntries(
      names.map((name, index) => {
        const cell = row.values?.[index];
        return [name, cell?.nullValue ? null : (cell?.value ?? null)];
      }),
    ),
  );
};

/**
 * Retry `effect` while a just-created user or database starts accepting
 * logins, which can take seconds. Wrap only idempotent work — a probe
 * query or a connection that runs one — never a migration batch.
 */
export const retryLogin = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  options?: { attempts?: number; interval?: Duration.Input },
): Effect.Effect<A, E, R> =>
  effect.pipe(
    Effect.retry({
      schedule: Schedule.spaced(options?.interval ?? "5 seconds"),
      times: options?.attempts ?? 6,
    }),
  );

/**
 * Run `SELECT 1` under {@link retryLogin}, then return the executor, so a
 * login delay is retried before any migration batch runs.
 */
export const probeExecutor = (executor: SqlExecutor): Effect.Effect<SqlExecutor, MigrationError> =>
  retryLogin(executor.query("SELECT 1")).pipe(Effect.as(executor));
