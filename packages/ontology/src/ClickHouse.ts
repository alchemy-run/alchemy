import { reveal } from "alchemy/Util/Redaction";
/**
 * An ontology in ClickHouse: every statement is a row of one table, and the
 * tables and class views are views ClickHouse answers over it.
 *
 * ```typescript
 * import * as OntologyClickHouse from "@alchemy.run/ontology/ClickHouse";
 * ```
 *
 * @module
 */
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Lake from "./Lake.ts";
import { StoreError } from "./Store.ts";

/**
 * A `Lake.Engine` on a ClickHouse server, over its HTTP interface: ClickHouse
 * Cloud, or one you run yourself.
 *
 * ClickHouse takes a recursive query only at the top of a statement, so an
 * ontology with a transitive property is refused when its store is built.
 * The views read their outer row from inside a subquery, which ClickHouse
 * plans from 26.11: 25.8 and 26.1 refuse them.
 *
 * **Example:** Keep the bank's facts in ClickHouse
 * ```typescript
 * export const BankStore = Lake.EngineStore(BankOntology).pipe(
 *   Layer.provide(
 *     OntologyClickHouse.Engine({
 *       url: "https://abc123.us-east-1.aws.clickhouse.cloud:8443",
 *       password: Config.Redacted("CLICKHOUSE_PASSWORD"),
 *     }),
 *   ),
 * );
 * ```
 *
 * @layer
 * @provides Lake.Engine
 * @product ClickHouse
 */
export const Engine = <E = never, R = never>(options: {
  /** The server's HTTP endpoint, such as `https://host:8443`. */
  readonly url: string;
  /**
   * The user to run statements as.
   * @default "default"
   */
  readonly user?: string;
  /** The user's password. */
  readonly password:
    | string
    | Redacted.Redacted<string>
    | Effect.Effect<string | Redacted.Redacted<string>, E, R>;
  /**
   * The database the table and views are in.
   * @default "default"
   */
  readonly database?: string;
}): Layer.Layer<Lake.Engine, E, HttpClient.HttpClient | R> =>
  Layer.effect(
    Lake.Engine,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const given = Effect.isEffect(options.password) ? yield* options.password : options.password;
      const password = reveal(given);
      return {
        dialect: "clickhouse" as const,
        query: Effect.fn(function* (sql: string) {
          const refused = (cause: unknown, detail = "") =>
            new StoreError({ message: `ClickHouse refused${detail}: ${sql}`, cause });
          const response = yield* client
            .execute(
              HttpClientRequest.post(options.url).pipe(
                HttpClientRequest.setUrlParams({
                  database: options.database ?? "default",
                  default_format: "JSON",
                  // A 64-bit integer is a number, as the other stores give it.
                  output_format_json_quote_64bit_integers: "0",
                  // An outer join's missing side is null, not a zero or an empty text.
                  join_use_nulls: "1",
                  // UNION drops what is said twice, as the other dialects' does.
                  union_default_mode: "DISTINCT",
                  // "value AS subject, subject AS value" swaps the columns:
                  // a name is the column's before it is another's alias.
                  prefer_column_name_to_alias: "1",
                }),
                HttpClientRequest.setHeaders({
                  "X-ClickHouse-User": options.user ?? "default",
                  "X-ClickHouse-Key": password,
                }),
                HttpClientRequest.bodyText(sql),
              ),
            )
            .pipe(Effect.mapError((cause) => refused(cause)));
          const body = yield* response.text.pipe(Effect.mapError((cause) => refused(cause)));
          if (response.status !== 200) return yield* refused(body, ` (${body.trim()})`);
          // A statement that returns no rows answers with no body.
          if (body.trim() === "") return [];
          return yield* Effect.try({
            try: () =>
              (JSON.parse(body) as { readonly data?: ReadonlyArray<Record<string, unknown>> })
                .data ?? [],
            catch: (cause) => refused(cause, " with what is not JSON"),
          });
        }),
      };
    }),
  );
