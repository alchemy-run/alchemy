import * as d1 from "@distilled.cloud/cloudflare/d1";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { exportDatabase } from "./ExportDatabase.ts";
import { importD1Database } from "./ImportDatabase.ts";
import { reorderD1Dump } from "./ReorderDump.ts";

export interface CloneDatabaseOptions {
  accountId: string;
  sourceDatabaseId: string;
  targetDatabaseId: string;
}

/**
 * D1 answered the empty-database check with a response that carried no
 * usable object count.
 */
export class D1EmptyCheckError extends Data.TaggedError("D1EmptyCheckError")<{
  databaseId: string;
  message: string;
}> {}

const EmptyCheckRow = Schema.Struct({
  n: Schema.Union([Schema.Number, Schema.String]),
});
const decodeEmptyCheckRows = Schema.decodeUnknownOption(Schema.Array(EmptyCheckRow));

/**
 * Whether a D1 database holds no user schema objects (tables, views,
 * triggers or indexes). D1's internal `_cf_*` tables and SQLite's
 * `sqlite_*` tables don't count. Fails closed with {@link D1EmptyCheckError}
 * if D1 returns no usable count.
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
    const first = Array.isArray(result.result) ? result.result[0] : undefined;
    const rows = decodeEmptyCheckRows(first?.results);
    const count = Option.isSome(rows) ? rows.value[0]?.n : undefined;
    const parsed =
      typeof count === "number"
        ? count
        : typeof count === "string" && count.trim() !== ""
          ? Number(count)
          : undefined;
    if (parsed === undefined || !Number.isFinite(parsed)) {
      return yield* new D1EmptyCheckError({
        databaseId: options.databaseId,
        message: `D1 returned no object count while checking whether database ${options.databaseId} is empty`,
      });
    }
    return parsed === 0;
  });

/**
 * Clone a D1 database by exporting from the source and importing into an
 * empty target. Fetches the SQL dump from the export's signed URL, reorders
 * it for foreign keys (all tables first, rows parent-first, then sequence
 * marks and stats, with indexes/triggers/views after the rows), and streams
 * the payload through the import flow. The target must be empty; importing
 * into a database that already has the dump's tables fails.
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
