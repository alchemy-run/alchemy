/**
 * An ontology's lake read by Trino: the engine that queries Iceberg tables
 * wherever they are kept, and the SQL Athena and Starburst speak too.
 *
 * ```typescript
 * import * as OntologyTrino from "@alchemy.run/ontology/Trino";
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

interface Page {
  readonly nextUri?: string;
  readonly columns?: ReadonlyArray<{ readonly name: string }>;
  readonly data?: ReadonlyArray<ReadonlyArray<unknown>>;
  readonly error?: { readonly message: string };
}

/**
 * A `Lake.Engine` on a Trino coordinator, over its HTTP protocol: Trino you
 * run, or Starburst.
 *
 * `catalog` and `schema` are where the lake's views are made. The lake's
 * table can be in another catalog: name it with `from` on the store.
 *
 * Trino unrolls a recursive query a fixed number of times, so an ontology
 * with a transitive property is refused when its store is built.
 *
 * **Example:** Read a lake kept in an Iceberg catalog
 * ```typescript
 * export const BankLake = Lake.EngineStore(BankOntology, {
 *   from: `"lake"."bank"."facts"`,
 * }).pipe(
 *   Layer.provide(
 *     OntologyTrino.Engine({
 *       url: "https://trino.internal:8443",
 *       user: "bank",
 *       catalog: "views",
 *       schema: "bank",
 *     }),
 *   ),
 * );
 * ```
 *
 * @layer
 * @provides Lake.Engine
 * @product Trino
 */
export const Engine = <E = never, R = never>(options: {
  /** The coordinator's address, such as `https://trino.internal:8443`. */
  readonly url: string;
  /** The user statements run as. */
  readonly user: string;
  /** The user's password, where the coordinator asks for one. */
  readonly password?:
    | string
    | Redacted.Redacted<string>
    | Effect.Effect<string | Redacted.Redacted<string>, E, R>;
  /** The catalog the lake's views are made in. */
  readonly catalog: string;
  /** The schema the lake's views are made in. */
  readonly schema: string;
}): Layer.Layer<Lake.Engine, E, HttpClient.HttpClient | R> =>
  Layer.effect(
    Lake.Engine,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const given = Effect.isEffect(options.password) ? yield* options.password : options.password;
      const password =
        given !== undefined && Redacted.isRedacted(given) ? Redacted.value(given) : given;
      const signed = (request: HttpClientRequest.HttpClientRequest) =>
        password === undefined
          ? request
          : HttpClientRequest.basicAuth(request, options.user, password);
      return {
        dialect: "trino" as const,
        query: Effect.fn(function* (sql: string) {
          const refused = (cause: unknown, detail?: string) =>
            new StoreError({
              message: `Trino refused${detail ? ` (${detail})` : ""}: ${sql}`,
              cause,
            });
          const page = (request: HttpClientRequest.HttpClientRequest) =>
            client.execute(signed(request)).pipe(
              Effect.mapError((cause) => refused(cause)),
              // A coordinator that is starting, or overloaded, answers with no statement at all.
              Effect.flatMap((response) =>
                response.status === 200
                  ? response.json.pipe(Effect.mapError((cause) => refused(cause)))
                  : Effect.flatMap(
                      response.text.pipe(Effect.mapError((cause) => refused(cause))),
                      (body) => Effect.fail(refused(body, `status ${response.status}`)),
                    ),
              ),
              Effect.map((body) => body as unknown as Page),
            );
          let current = yield* page(
            HttpClientRequest.post(`${options.url.replace(/\/+$/, "")}/v1/statement`).pipe(
              HttpClientRequest.setHeaders({
                "X-Trino-User": options.user,
                "X-Trino-Catalog": options.catalog,
                "X-Trino-Schema": options.schema,
              }),
              HttpClientRequest.bodyText(sql),
            ),
          );
          let columns = current.columns;
          const rows: Array<ReadonlyArray<unknown>> = [...(current.data ?? [])];
          // A statement is answered a page at a time, until no page follows.
          while (current.error === undefined && current.nextUri !== undefined) {
            current = yield* page(HttpClientRequest.get(current.nextUri));
            columns ??= current.columns;
            rows.push(...(current.data ?? []));
          }
          if (current.error !== undefined) return yield* refused(current, current.error.message);
          return rows.map((row) =>
            Object.fromEntries((columns ?? []).map((column, i) => [column.name, row[i]])),
          );
        }),
      };
    }),
  );
