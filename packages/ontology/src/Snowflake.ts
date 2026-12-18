import { reveal } from "alchemy/Util/Redaction";
/**
 * An ontology in Snowflake: every statement is a row of one table, and the
 * tables and class views are views Snowflake answers over it.
 *
 * Not yet run against Snowflake. See `Engine`.
 *
 * ```typescript
 * import * as OntologySnowflake from "@alchemy.run/ontology/Snowflake";
 * ```
 *
 * @module
 */
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Lake from "./Lake.ts";
import { StoreError } from "./Store.ts";

interface Answer {
  readonly code?: string;
  readonly message?: string;
  readonly statementHandle?: string;
  readonly resultSetMetaData?: {
    readonly rowType: ReadonlyArray<{ readonly name: string; readonly type: string }>;
    readonly partitionInfo?: ReadonlyArray<unknown>;
  };
  readonly data?: ReadonlyArray<ReadonlyArray<string | null>>;
}

/** One cell, which Snowflake gives as text, as a value of its column's type. */
const cellOf = (value: string | null, type: string): unknown =>
  value === null
    ? null
    : type === "fixed" || type === "real"
      ? Number(value)
      : type === "boolean"
        ? value === "true"
        : value;

/**
 * A `Lake.Engine` on Snowflake, over its SQL API, signed in with a
 * programmatic access token.
 *
 * Snowflake takes a recursive query only at the top of a statement, so an
 * ontology with a transitive property is refused when its store is built.
 *
 * This engine has not yet been run against Snowflake: no account was at
 * hand when it was written. Every other warehouse needed a change its own
 * server showed, so expect one here, and run the store cases
 * (`test/Ontology/Snowflake.test.ts`) against your account before relying
 * on it.
 *
 * **Example:** Keep the bank's facts in Snowflake
 * ```typescript
 * export const BankStore = Lake.EngineStore(BankOntology).pipe(
 *   Layer.provide(
 *     OntologySnowflake.Engine({
 *       account: "acme-prod",
 *       token: Config.Redacted("SNOWFLAKE_TOKEN"),
 *       warehouse: "COMPUTE_WH",
 *       database: "BANK",
 *       schema: "PUBLIC",
 *     }),
 *   ),
 * );
 * ```
 *
 * @layer
 * @provides Lake.Engine
 * @product Snowflake
 */
export const Engine = <E = never, R = never>(options: {
  /** The account identifier, as in `https://<account>.snowflakecomputing.com`. */
  readonly account: string;
  /** A programmatic access token of the user statements run as. */
  readonly token:
    | string
    | Redacted.Redacted<string>
    | Effect.Effect<string | Redacted.Redacted<string>, E, R>;
  /** The warehouse that runs the statements. */
  readonly warehouse: string;
  /** The database the table and views are in. */
  readonly database: string;
  /** The schema the table and views are in. */
  readonly schema: string;
  /** The role statements run as, when it is not the user's default. */
  readonly role?: string;
}): Layer.Layer<Lake.Engine, E, HttpClient.HttpClient | R> =>
  Layer.effect(
    Lake.Engine,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const given = Effect.isEffect(options.token) ? yield* options.token : options.token;
      const token = reveal(given);
      const base = `https://${options.account}.snowflakecomputing.com/api/v2/statements`;
      const signed = HttpClientRequest.setHeaders({
        Authorization: `Bearer ${token}`,
        "X-Snowflake-Authorization-Token-Type": "PROGRAMMATIC_ACCESS_TOKEN",
        Accept: "application/json",
      });
      return {
        dialect: "snowflake" as const,
        query: Effect.fn(function* (sql: string) {
          const refused = (cause: unknown, detail?: string) =>
            new StoreError({
              message: `Snowflake refused${detail ? ` (${detail})` : ""}: ${sql}`,
              cause,
            });
          const answerOf = (request: HttpClientRequest.HttpClientRequest) =>
            client.execute(signed(request)).pipe(
              Effect.mapError((cause) => refused(cause)),
              Effect.flatMap((response) =>
                response.json.pipe(
                  Effect.mapError((cause) => refused(cause, `status ${response.status}`)),
                  Effect.map((body) => ({
                    status: response.status,
                    body: body as unknown as Answer,
                  })),
                ),
              ),
            );
          let answer = yield* answerOf(
            HttpClientRequest.post(base).pipe(
              HttpClientRequest.bodyJsonUnsafe({
                statement: sql,
                timeout: 120,
                warehouse: options.warehouse,
                database: options.database,
                schema: options.schema,
                ...(options.role === undefined ? {} : { role: options.role }),
                // The compiler quotes a column where it names one and not where it
                // reads one: with this, Snowflake takes both as the same name.
                parameters: { QUOTED_IDENTIFIERS_IGNORE_CASE: "true" },
              }),
            ),
          );
          // A statement that is still running answers 202, and is asked for again.
          if (answer.status === 202 && answer.body.statementHandle !== undefined) {
            answer = yield* answerOf(
              HttpClientRequest.get(`${base}/${answer.body.statementHandle}`),
            ).pipe(
              Effect.repeat({
                schedule: Schedule.spaced("500 millis"),
                until: (polled) => polled.status !== 202,
                times: 240,
              }),
            );
          }
          if (answer.status !== 200) {
            return yield* refused(answer.body, answer.body.message ?? `status ${answer.status}`);
          }
          const columns = answer.body.resultSetMetaData?.rowType ?? [];
          const rows: Array<ReadonlyArray<string | null>> = [...(answer.body.data ?? [])];
          // A large result comes in parts: the first is in the answer.
          const parts = answer.body.resultSetMetaData?.partitionInfo?.length ?? 1;
          for (let part = 1; part < parts; part++) {
            const next = yield* answerOf(
              HttpClientRequest.get(`${base}/${answer.body.statementHandle}`).pipe(
                HttpClientRequest.setUrlParams({ partition: String(part) }),
              ),
            );
            rows.push(...(next.body.data ?? []));
          }
          return rows.map((row) =>
            Object.fromEntries(
              // A name the statement did not quote comes back in capitals.
              columns.map((column, i) => [column.name.toLowerCase(), cellOf(row[i]!, column.type)]),
            ),
          );
        }),
      };
    }),
  );
