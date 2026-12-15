/**
 * An ontology's property graph in a database reached over Bolt: Memgraph,
 * or Neo4j where its HTTP endpoint is not.
 *
 * ```typescript
 * import * as OntologyBolt from "@alchemy.run/ontology/Bolt";
 * ```
 *
 * @module
 */
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as PropertyGraph from "./PropertyGraph.ts";
import { StoreError } from "./Store.ts";

/** A value as Bolt gives it: a 64-bit integer is a number where it fits one. */
const plain = (value: unknown): unknown => {
  if (value === null || typeof value !== "object") {
    return typeof value === "bigint" ? Number(value) : value;
  }
  if (Array.isArray(value)) return value.map(plain);
  const integer = value as { toNumber?: () => number; low?: number; high?: number };
  if (typeof integer.toNumber === "function" && "low" in integer && "high" in integer) {
    return integer.toNumber();
  }
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, plain(item)]),
  );
};

/**
 * A `PropertyGraph.Database` over the Bolt protocol, through `neo4j-driver`.
 * Each query opens a connection and closes it, so nothing is held between
 * requests.
 *
 * Bolt is a TCP protocol the driver speaks from Node.js and Bun. It does not
 * run in a Cloudflare Worker: there, use `PropertyGraph.Neo4j` over HTTP.
 *
 * **Example:** Keep the bank's facts in Memgraph
 * ```typescript
 * export const BankStore = PropertyGraph.Store(BankOntology).pipe(
 *   Layer.provide(
 *     OntologyBolt.Database({
 *       url: "bolt://memgraph.internal:7687",
 *       user: "memgraph",
 *       password: Config.Redacted("MEMGRAPH_PASSWORD"),
 *     }),
 *   ),
 * );
 * ```
 *
 * @layer
 * @provides PropertyGraph.Database
 * @peer neo4j-driver
 * @product Memgraph
 */
export const Database = <E = never, R = never>(options: {
  /** The server's Bolt address, such as `bolt://host:7687` or `neo4j+s://abc123.databases.neo4j.io`. */
  readonly url: string;
  /** The database to keep the graph in, where the server has several. */
  readonly database?: string;
  /** The user to run queries as. Leave out, with `password`, for a server with no authentication. */
  readonly user?: string;
  /** The user's password. */
  readonly password?:
    | string
    | Redacted.Redacted<string>
    | Effect.Effect<string | Redacted.Redacted<string>, E, R>;
}): Layer.Layer<PropertyGraph.Database, E, R> =>
  Layer.effect(
    PropertyGraph.Database,
    Effect.gen(function* () {
      const given = Effect.isEffect(options.password) ? yield* options.password : options.password;
      const password =
        given !== undefined && Redacted.isRedacted(given) ? Redacted.value(given) : given;
      return {
        query: (statement: string, parameters = {}) => {
          const refused = (cause: unknown) =>
            new StoreError({
              message: `The graph database refused${cause instanceof Error ? ` (${cause.message})` : ""}: ${statement}`,
              cause,
            });
          return Effect.acquireUseRelease(
            Effect.tryPromise({
              try: async () => {
                const neo4j = (await import("neo4j-driver")).default;
                return neo4j.driver(
                  options.url,
                  options.user === undefined
                    ? undefined
                    : neo4j.auth.basic(options.user, password ?? ""),
                );
              },
              catch: refused,
            }),
            (driver) =>
              Effect.tryPromise({
                try: async () => {
                  const result = await driver.executeQuery(
                    statement,
                    parameters as Record<string, unknown>,
                    options.database === undefined ? undefined : { database: options.database },
                  );
                  return result.records.map(
                    (record) => plain(record.toObject()) as PropertyGraph.Row,
                  );
                },
                catch: refused,
              }),
            (driver) => Effect.promise(() => driver.close()),
          );
        },
      };
    }),
  );
