import {
  makeStatementExecutor,
  migrationError,
  type Rows,
  type SqlExecutor,
} from "@alchemy.run/sql/Migrations";
import { reveal } from "alchemy/Util/Redaction";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as Redacted from "effect/Redacted";

/**
 * SQL over a Bunny Database's own endpoint: libSQL's Hrana-over-HTTP
 * protocol (`POST https://<database host>/v2/pipeline`). Deploy-time work
 * (the readiness probe, migrations) uses it instead of `@libsql/client`, so
 * the provider needs no driver and runs anywhere `HttpClient` does.
 *
 * This is a raw `HttpClient` request, not a distilled operation: the endpoint
 * is the database's data plane on its own host, authenticated by a database
 * token, and is not part of the bunny.net API the SDK is generated from.
 *
 * @see https://docs.bunny.net/database/connect/sql-api
 */
export class SqlError extends Data.TaggedError("Bunny::Database::SqlError")<{
  message: string;
  code?: string;
  cause?: unknown;
}> {}

/** How to reach one database. */
export interface SqlConnection {
  /** `https://<hostname>` of the database (the `httpUrl` attribute). */
  url: string;
  /** A database access token. */
  token: Redacted.Redacted<string>;
}

type Value =
  | { type: "null" }
  | { type: "integer"; value: string }
  | { type: "float"; value: number }
  | { type: "text"; value: string }
  | { type: "blob"; base64: string };

interface ExecuteResult {
  cols: Array<{ name: string | null }>;
  rows: Value[][];
}

interface PipelineResponse {
  results?: Array<
    | { type: "ok"; response: { type: string; result?: ExecuteResult } }
    | { type: "error"; error: { message: string; code?: string } }
  >;
}

const fromValue = (value: Value | undefined): unknown => {
  switch (value?.type) {
    case "integer":
      return Number(value.value);
    case "float":
    case "text":
      return value.value;
    case "blob":
      return Buffer.from(value.base64, "base64");
    default:
      return null;
  }
};

type PipelineRequest =
  | { type: "execute"; stmt: { sql: string } }
  | { type: "sequence"; sql: string };

/** Run one request and close the stream; a SQL error inside the 200 fails. */
const pipeline = (connection: SqlConnection, request: PipelineRequest) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const failed = (cause: unknown) => new SqlError({ message: String(cause), cause });
    const response = yield* client
      .execute(
        HttpClientRequest.post(`${connection.url.replace(/\/$/, "")}/v2/pipeline`).pipe(
          HttpClientRequest.bearerToken(reveal(connection.token)),
          HttpClientRequest.bodyJsonUnsafe({ requests: [request, { type: "close" }] }),
        ),
      )
      .pipe(Effect.mapError(failed));
    if (response.status < 200 || response.status >= 300) {
      const text = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
      return yield* new SqlError({
        message: `Bunny Database SQL request failed with HTTP ${response.status}: ${text}`,
      });
    }
    const body = (yield* response.json.pipe(Effect.mapError(failed))) as PipelineResponse;
    const result = body.results?.[0];
    if (result === undefined) {
      return yield* new SqlError({ message: "Bunny Database returned no result" });
    }
    if (result.type === "error") {
      return yield* new SqlError({ message: result.error.message, code: result.error.code });
    }
    return result.response.result;
  });

/** Execute one statement and return its rows as objects. */
export const query = (
  connection: SqlConnection,
  sql: string,
): Effect.Effect<Rows, SqlError, HttpClient.HttpClient> =>
  pipeline(connection, { type: "execute", stmt: { sql } }).pipe(
    Effect.map((result) =>
      (result?.rows ?? []).map((row) =>
        Object.fromEntries(
          (result?.cols ?? []).map((col, i) => [col.name ?? String(i), fromValue(row[i])]),
        ),
      ),
    ),
  );

/**
 * Execute a `;`-separated script as one Hrana `sequence`. A failing statement
 * stops the sequence, and closing the stream rolls back a transaction the
 * script left open.
 */
export const sequence = (
  connection: SqlConnection,
  sql: string,
): Effect.Effect<void, SqlError, HttpClient.HttpClient> =>
  pipeline(connection, { type: "sequence", sql }).pipe(Effect.asVoid);

/** A migration executor over one database connection. */
export const makeMigrationExecutor = (
  connection: SqlConnection,
  client: HttpClient.HttpClient,
): SqlExecutor => {
  const run = <A>(effect: Effect.Effect<A, SqlError, HttpClient.HttpClient>) =>
    effect.pipe(
      Effect.provideService(HttpClient.HttpClient, client),
      Effect.mapError(migrationError("Bunny Database SQL")),
    );
  // `query` sends one statement as an `execute` (it returns rows); `batch`
  // gets `BEGIN; ...; COMMIT;` from the shared executor, which only a
  // `sequence` accepts.
  const single = makeStatementExecutor({
    dialect: "sqlite",
    batch: "transaction",
    execute: (sql) => run(query(connection, sql)),
  });
  const script = makeStatementExecutor({
    dialect: "sqlite",
    batch: "transaction",
    execute: (sql) => run(sequence(connection, sql)).pipe(Effect.as([])),
  });
  return { ...single, batch: script.batch };
};
