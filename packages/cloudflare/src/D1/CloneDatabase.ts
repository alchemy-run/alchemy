import * as d1 from "@distilled.cloud/cloudflare/d1";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { exportDatabase } from "./ExportDatabase.ts";
import { importD1Database } from "./ImportDatabase.ts";
import { reorderD1Dump } from "./ReorderDump.ts";

export interface CloneDatabaseOptions {
  accountId: string;
  sourceDatabaseId: string;
  targetDatabaseId: string;
}

/**
 * Whether a D1 database holds no user schema objects (tables, views,
 * triggers or indexes). D1's internal `_cf_*` tables and SQLite's
 * `sqlite_*` tables don't count. Fails closed if D1 returns no count.
 */
export const isDatabaseEmpty = (options: { accountId: string; databaseId: string }) =>
  Effect.gen(function* () {
    const queryDb = yield* d1.queryD1;
    const result = yield* queryDb({
      accountId: options.accountId,
      databaseId: options.databaseId,
      sql:
        "SELECT count(*) AS n FROM sqlite_schema " +
        "WHERE type IN ('table', 'view', 'trigger', 'index') " +
        "AND substr(name, 1, 4) <> '_cf_' AND substr(name, 1, 7) <> 'sqlite_'",
    });
    const rows = result.result[0]?.results as Array<{ n: number | string }> | undefined;
    const count = rows?.[0]?.n;
    if (count === undefined || count === null || String(count).trim() === "") {
      return yield* Effect.die(
        `D1 returned no object count while checking whether database ${options.databaseId} is empty`,
      );
    }
    return Number(count) === 0;
  });

/**
 * Clone a D1 database by exporting from the source and importing into an
 * empty target. Fetches the SQL dump from the export's signed URL, reorders
 * it for foreign keys (all tables first, rows parent-first, then sequence
 * marks and stats, with indexes/triggers/views after the rows), and streams
 * the payload through the import flow. The target must be empty; importing
 * into a database that already has the dump's tables fails. Source and target
 * must differ.
 */
export const cloneDatabase = (options: CloneDatabaseOptions) =>
  Effect.gen(function* () {
    const exportResult = yield* exportDatabase({
      accountId: options.accountId,
      databaseId: options.sourceDatabaseId,
    });

    const client = yield* HttpClient.HttpClient;
    const dumpRes = yield* client
      .execute(HttpClientRequest.get(exportResult.signedUrl))
      .pipe(Effect.orDie);
    if (dumpRes.status < 200 || dumpRes.status >= 300) {
      return yield* Effect.die(`Failed to fetch D1 export dump (${dumpRes.status})`);
    }
    const sqlData = yield* dumpRes.text.pipe(Effect.orDie);
    const reordered = yield* Effect.sync(() => reorderD1Dump(sqlData));

    return yield* importD1Database({
      accountId: options.accountId,
      databaseId: options.targetDatabaseId,
      sqlData: reordered,
      filename: exportResult.filename,
    });
  });
