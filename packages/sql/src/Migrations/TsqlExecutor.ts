import * as Effect from "effect/Effect";
import type { Connection, Request } from "tedious";
import { MigrationError, type SqlExecutor } from "./Format.ts";
import { inlineSqlParams } from "./Utils.ts";

type RequestClass = new (
  sql: string,
  callback: (error: Error | null | undefined, rowCount?: number, rows?: unknown[]) => void,
) => Request;

interface Column {
  readonly metadata: { readonly colName: string };
  readonly value: unknown;
}

/** Run one T-SQL batch and collect its rows as objects keyed by column. */
const runBatch = (connection: Connection, RequestCtor: RequestClass, sql: string) =>
  new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
    const request = new RequestCtor(sql, (error, _rowCount, rows) => {
      if (error) reject(error);
      else
        resolve(
          ((rows ?? []) as Column[][]).map((row) =>
            Object.fromEntries(row.map((column) => [column.metadata.colName, column.value])),
          ),
        );
    });
    connection.execSqlBatch(request);
  });

/**
 * Adapt an open `tedious` connection into the registry's
 * {@link SqlExecutor}. The connection must be opened with
 * `rowCollectionOnRequestCompletion: true`. Params are inlined as T-SQL
 * literals. A batch runs inside `BEGIN TRANSACTION` / `COMMIT`; SQL Server
 * commits DDL transactionally, so a failed migration leaves nothing behind.
 *
 * The `tedious` import is type-only: how the connection is opened (SQL
 * login, an Entra token) stays with the database provider.
 */
export const makeTsqlMigrationExecutor = (
  connection: Connection,
  RequestCtor: RequestClass,
): SqlExecutor => ({
  dialect: "tsql",
  query: (sql, params) =>
    Effect.tryPromise({
      try: () => runBatch(connection, RequestCtor, inlineSqlParams(sql, params ?? [], "tsql")),
      catch: (cause) =>
        new MigrationError({ message: `T-SQL query failed: ${String(cause)}`, cause }),
    }),
  batch: (statements) =>
    Effect.tryPromise({
      try: () =>
        runBatch(
          connection,
          RequestCtor,
          [
            "SET XACT_ABORT ON;",
            "BEGIN TRANSACTION;",
            ...statements.map((statement) => {
              const trimmed = statement.trim();
              return trimmed.endsWith(";") ? trimmed : `${trimmed};`;
            }),
            "COMMIT;",
          ].join("\n"),
        ),
      catch: (cause) =>
        new MigrationError({ message: `T-SQL migration batch failed: ${String(cause)}`, cause }),
    }).pipe(Effect.asVoid),
});
