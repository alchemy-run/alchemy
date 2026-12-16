/**
 * An ontology's facts as a property graph, in any database that speaks
 * openCypher: a node per individual, an edge per pair of a property between
 * individuals, and a node property per data value.
 *
 * ```typescript
 * import * as PropertyGraph from "@alchemy.run/ontology/PropertyGraph";
 * ```
 *
 * @module
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { evaluate } from "./Evaluate.ts";
import {
  type ClassExpression,
  isDataProperty,
  type NamedClass,
  type NamedProperty,
} from "./Expression.ts";
import {
  type Change,
  NotListable,
  ofTerms,
  type Store as OntologyStore,
  StoreError,
} from "./Store.ts";
import type { Ontology, StoreKey } from "./Vocabulary.ts";

/** One row of a query's result: what its `RETURN` names, by name. */
export type Row = Readonly<Record<string, unknown>>;

/**
 * The graph database a `PropertyGraph.Store` keeps its facts in: it runs an
 * openCypher query with its parameters and gives back the rows.
 */
export class Database extends Context.Service<
  Database,
  {
    readonly query: (
      query: string,
      parameters?: Readonly<Record<string, unknown>>,
    ) => Effect.Effect<ReadonlyArray<Row>, StoreError>;
  }
>()("alchemy/Ontology/PropertyGraph/Database") {}

/** The label every individual's node has: a node is found by it and its `id`. */
export const Individual = "Individual";
/** The label of a node that holds one data value, in its `value`. */
export const Literal = "Literal";

/** A name as an openCypher identifier. */
const named = (name: string): string => `\`${name.replaceAll("`", "")}\``;

/** The node property that says an individual was declared to be of a class. */
const declaredAs = (cls: string): string => named(`declared ${cls}`);

const isValue = (value: unknown): value is string | number | boolean =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean";

/** The label an individual of a class is also given, when the class has a name. */
const labelOf = (expression: ClassExpression): string =>
  expression._tag === "Class" ? `:${named(expression.name)}` : "";

/**
 * A store that keeps an ontology's facts as a property graph:
 *
 * - an individual is a node labelled `Individual`, with its `id`, and
 *   labelled with each class it is stated or declared to be of;
 * - a pair of a property between individuals is an edge named after the
 *   property;
 * - a data value is a node property named after the property, or, when the
 *   property may have several, an edge to a `Literal` node holding it.
 *
 * So the graph is one anything that speaks openCypher can traverse, knowing
 * nothing of the ontology. The store's own reads load the facts and answer
 * over them as `Ontology.MemoryStore` does: every expression has an answer,
 * and each read costs a scan of the graph.
 *
 * **Example:** Keep the bank's facts in a graph
 * ```typescript
 * const BankStore = PropertyGraph.Store(BankOntology).pipe(
 *   Layer.provide(OntologyAWS.Neptune(graph)),
 * );
 * ```
 *
 * **Example:** Traverse it without the ontology
 * ```cypher
 * MATCH (a:Account)-[:HeldBy]->(c:Customer {id: 'sam'}) WHERE a.Balance < 0 RETURN a.id
 * ```
 *
 * @layer
 * @provides Ontology.Store
 */
export const Store = <Name extends string>(
  ontology: Ontology<Name, any>,
): Layer.Layer<StoreKey<Name>, never, Database> =>
  Layer.effect(
    ontology.Store,
    Effect.gen(function* () {
      const database = yield* Database;
      const run = database.query;

      // What the ontology says of a property, when it lists it.
      const said = (property: NamedProperty<string, any, any>) =>
        ontology.properties.get(property.name) ?? property;

      const checked = (what: string, value: unknown) =>
        isValue(value)
          ? Effect.succeed(value)
          : Effect.fail(
              new StoreError({
                message: `A graph keeps text, numbers and booleans: ${what} is none of them.`,
              }),
            );

      // A property with one data value is a property of the node, beside the node's own.
      const kept = (property: NamedProperty<string, any, any>) =>
        isDataProperty(property) &&
        property.characteristics.includes("Functional") &&
        (property.name === "id" || property.name.startsWith("declared "))
          ? Effect.fail(
              new StoreError({
                message: `A node's "id" and "declared …" properties are the graph's own: the property "${property.name}" would be written over them. Give it another name.`,
              }),
            )
          : Effect.succeed(property);

      /** The node of an individual, made if it is missing. `id` is where a statement has its id. */
      const nodeOf = (as: string, expression: ClassExpression, id: string) =>
        `MERGE (${as}:${Individual} {id: ${id}}) SET ${as}${labelOf(expression) || `:${Individual}`}`;
      const node = (as: string, expression: ClassExpression, id: string) =>
        nodeOf(as, expression, `$${id}`);

      /**
       * Many writes, as one statement for each run of the same kind of write
       * to the same term. Writes to different terms touch different parts of
       * a node, so each term's are made together, in the order given.
       */
      const apply = Effect.fn(function* (changes: ReadonlyArray<Change>) {
        interface Run {
          readonly kind: string;
          readonly statement: string;
          /** For a functional property, the row that stands for a subject: a later value replaces it. */
          readonly bySubject?: Map<unknown, number>;
          readonly rows: Array<Record<string, unknown> | undefined>;
        }
        const terms = new Map<string, Array<Run>>();
        const into = (
          term: string,
          kind: string,
          statement: () => string,
          single: boolean,
        ): Run => {
          let runs = terms.get(term);
          if (runs === undefined) terms.set(term, (runs = []));
          let last = runs[runs.length - 1];
          if (last === undefined || last.kind !== kind) {
            last = {
              kind,
              statement: statement(),
              rows: [],
              ...(single ? { bySubject: new Map<unknown, number>() } : {}),
            };
            runs.push(last);
          }
          return last;
        };
        for (const change of changes) {
          if (change._tag === "Declare" || change._tag === "Undeclare") {
            const cls = change.class;
            const id = yield* checked(`an individual of ${cls.name}`, change.individual);
            const isSaid = change._tag === "Declare";
            into(
              `class ${cls.name}`,
              change._tag,
              () =>
                isSaid
                  ? `UNWIND $rows AS row ${nodeOf("n", cls, "row.id")}, n.${declaredAs(cls.name)} = true`
                  : `UNWIND $rows AS row MATCH (n:${Individual} {id: row.id}) REMOVE n.${declaredAs(cls.name)}`,
              false,
            ).rows.push({ id });
            continue;
          }
          const property = yield* change.property.pipe(said, kept);
          const edge = named(property.name);
          const subject = yield* checked(`a subject of ${property.name}`, change.subject);
          const functional = property.characteristics.includes("Functional");
          const data = isDataProperty(property);
          if (change._tag === "Assert") {
            const value = yield* checked(`a value of ${property.name}`, change.value);
            const from = nodeOf("s", property.domain, "row.subject");
            const run = into(
              `property ${property.name}`,
              "Assert",
              () =>
                !data
                  ? `UNWIND $rows AS row ${from} ${nodeOf("o", property.range, "row.value")} MERGE (s)-[:${edge}]->(o)` +
                    (functional
                      ? ` WITH s, row MATCH (s)-[r:${edge}]->(x) WHERE x.id <> row.value DELETE r`
                      : "")
                  : functional
                    ? `UNWIND $rows AS row ${from}, s.${edge} = row.value`
                    : `UNWIND $rows AS row ${from} MERGE (v:${Literal} {value: row.value}) MERGE (s)-[:${edge}]->(v)`,
              functional,
            );
            // A statement may make every row's value before it takes any other back:
            // a subject given two values in it would be left with neither.
            const before = run.bySubject?.get(subject);
            if (before !== undefined) run.rows[before] = undefined;
            run.bySubject?.set(subject, run.rows.length);
            run.rows.push({ subject, value });
            continue;
          }
          const only = change.value !== undefined;
          const row = {
            subject,
            ...(only ? { value: yield* checked(`a value of ${property.name}`, change.value) } : {}),
          };
          into(
            `property ${property.name}`,
            `Retract ${only}`,
            () =>
              data && functional
                ? `UNWIND $rows AS row MATCH (s:${Individual} {id: row.subject})${only ? ` WHERE s.${edge} = row.value` : ""} REMOVE s.${edge}`
                : `UNWIND $rows AS row MATCH (s:${Individual} {id: row.subject})-[r:${edge}]->(o)${only ? ` WHERE o.${data ? "value" : "id"} = row.value` : ""} DELETE r` +
                  // A value's node is kept only while something still has the value.
                  (data
                    ? ` WITH DISTINCT o OPTIONAL MATCH (o)<-[held]-() WITH o, count(held) AS holders WHERE holders = 0 DELETE o`
                    : ""),
            false,
          ).rows.push(row);
        }
        for (const runs of terms.values()) {
          for (const { statement, rows } of runs) {
            const made = rows.filter((row) => row !== undefined);
            for (let from = 0; from < made.length; from += 1000) {
              yield* run(statement, { rows: made.slice(from, from + 1000) });
            }
          }
        }
      });

      const facts = Effect.gen(function* () {
        const edges = yield* run(
          `MATCH (s:${Individual})-[r]->(o) RETURN type(r) AS property, s.id AS subject, o.id AS individual, o.value AS value, '${Literal}' IN labels(o) AS literal`,
        );
        const nodes = yield* run(
          `MATCH (n:${Individual}) RETURN n.id AS id, properties(n) AS said`,
        );
        const pairs = new Map<string, Array<readonly [unknown, unknown]>>();
        const individuals = new Map<string, Array<unknown>>();
        const add = <V>(map: Map<string, Array<V>>, key: string, value: V) => {
          const found = map.get(key);
          if (found) found.push(value);
          else map.set(key, [value]);
        };
        for (const edge of edges) {
          add(pairs, String(edge.property), [
            edge.subject,
            edge.literal === true ? edge.value : edge.individual,
          ]);
        }
        for (const { id, said } of nodes) {
          for (const [key, value] of Object.entries((said ?? {}) as Record<string, unknown>)) {
            if (key === "id") continue;
            if (key.startsWith("declared ")) add(individuals, key.slice("declared ".length), id);
            else add(pairs, key, [id, value]);
          }
        }
        return evaluate(ontology, {
          pairs: (property) => pairs.get(property) ?? [],
          individuals: (cls) => individuals.get(cls) ?? [],
        });
      });

      const declare = (isSaid: boolean) =>
        Effect.fn(function* (cls: NamedClass<string, any>, individual: unknown) {
          const id = yield* checked(`an individual of ${cls.name}`, individual);
          yield* run(
            isSaid
              ? `${node("n", cls, "id")}, n.${declaredAs(cls.name)} = true`
              : `MATCH (n:${Individual} {id: $id}) REMOVE n.${declaredAs(cls.name)}`,
            { id },
          );
        });

      return ofTerms({
        apply,
        assert: Effect.fn(function* (given, subject, value) {
          const listed = said(given);
          const property = yield* kept(listed);
          const edge = named(property.name);
          const parameters = {
            subject: yield* checked(`a subject of ${property.name}`, subject),
            value: yield* checked(`a value of ${property.name}`, value),
          };
          const functional = property.characteristics.includes("Functional");
          const from = node("s", property.domain, "subject");
          if (!isDataProperty(property)) {
            // One statement: the new value is there before the others go, and nothing is between.
            yield* run(
              `${from} ${node("o", property.range, "value")} MERGE (s)-[:${edge}]->(o)` +
                (functional
                  ? ` WITH s MATCH (s)-[r:${edge}]->(x) WHERE x.id <> $value DELETE r`
                  : ""),
              parameters,
            );
          } else if (functional) {
            yield* run(`${from}, s.${edge} = $value`, parameters);
          } else {
            yield* run(
              `${from} MERGE (v:${Literal} {value: $value}) MERGE (s)-[:${edge}]->(v)`,
              parameters,
            );
          }
        }),
        retract: Effect.fn(function* (given, subject, value) {
          const listed = said(given);
          const property = yield* kept(listed);
          const edge = named(property.name);
          const parameters = {
            subject: yield* checked(`a subject of ${property.name}`, subject),
            ...(value === undefined
              ? {}
              : { value: yield* checked(`a value of ${property.name}`, value) }),
          };
          const data = isDataProperty(property);
          if (data && property.characteristics.includes("Functional")) {
            yield* run(
              `MATCH (s:${Individual} {id: $subject})${value === undefined ? "" : ` WHERE s.${edge} = $value`} REMOVE s.${edge}`,
              parameters,
            );
            return;
          }
          const only = value === undefined ? "" : ` WHERE o.${data ? "value" : "id"} = $value`;
          yield* run(
            `MATCH (s:${Individual} {id: $subject})-[r:${edge}]->(o)${only} DELETE r` +
              // A value's node is kept only while something still has the value.
              (data
                ? ` WITH DISTINCT o OPTIONAL MATCH (o)<-[held]-() WITH o, count(held) AS holders WHERE holders = 0 DELETE o`
                : ""),
            parameters,
          );
        }),
        declare: declare(true),
        undeclare: declare(false),
        members: (expression) =>
          Effect.flatMap(facts, (evaluation) => {
            const members = evaluation.members(expression);
            return members === undefined
              ? Effect.fail(NotListable.make({}))
              : Effect.succeed(members);
          }),
        has: (expression, individual) =>
          Effect.map(facts, (evaluation) => evaluation.has(expression, individual)),
        // Each read loads the graph: what is asked together is answered from one load.
        hasEach: (expressions, individual) =>
          Effect.map(facts, (evaluation) =>
            expressions.map((expression) => evaluation.has(expression, individual)),
          ),
        pairs: (property, subjects) =>
          Effect.map(facts, (evaluation) =>
            subjects.flatMap((subject) =>
              evaluation.values(property, subject).map((value) => [subject, value] as const),
            ),
          ),
        values: (property, subject) =>
          Effect.map(facts, (evaluation) => evaluation.values(property, subject)),
        subjects: (property, value) =>
          Effect.map(facts, (evaluation) => evaluation.subjects(property, value)),
        violations: Effect.map(facts, (evaluation) => evaluation.violations()),
      } satisfies OntologyStore);
    }),
  );

/**
 * A `PropertyGraph.Database` on Neo4j, over its Query API: a server you run
 * (5.19 or later), or Neo4j Aura.
 *
 * **Example:** Keep the bank's facts in Neo4j Aura
 * ```typescript
 * export const BankStore = PropertyGraph.Store(BankOntology).pipe(
 *   Layer.provide(
 *     PropertyGraph.Neo4j({
 *       url: "https://abc123.databases.neo4j.io",
 *       user: "neo4j",
 *       password: Config.Redacted("NEO4J_PASSWORD"),
 *     }),
 *   ),
 * );
 * ```
 *
 * @layer
 * @provides PropertyGraph.Database
 * @product Neo4j
 */
export const Neo4j = <E = never, R = never>(options: {
  /** The server's HTTP endpoint, such as `https://abc123.databases.neo4j.io`. */
  readonly url: string;
  /**
   * The database to keep the graph in.
   * @default "neo4j"
   */
  readonly database?: string;
  /** The user to run queries as. Leave out, with `password`, for a server with no authentication. */
  readonly user?: string;
  /** The user's password. */
  readonly password?:
    | string
    | Redacted.Redacted<string>
    | Effect.Effect<string | Redacted.Redacted<string>, E, R>;
}): Layer.Layer<Database, E, HttpClient.HttpClient | R> =>
  Layer.effect(
    Database,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const given = Effect.isEffect(options.password) ? yield* options.password : options.password;
      const password =
        given !== undefined && Redacted.isRedacted(given) ? Redacted.value(given) : given;
      const endpoint = `${options.url.replace(/\/+$/, "")}/db/${options.database ?? "neo4j"}/query/v2`;
      return {
        query: Effect.fn(function* (statement: string, parameters = {}) {
          const refused = (cause: unknown, detail?: string) =>
            new StoreError({
              message: `Neo4j refused${detail ? ` (${detail})` : ""}: ${statement}`,
              cause,
            });
          const request = HttpClientRequest.post(endpoint).pipe(
            HttpClientRequest.acceptJson,
            HttpClientRequest.bodyJsonUnsafe({ statement, parameters }),
          );
          const response = yield* client
            .execute(
              options.user === undefined
                ? request
                : HttpClientRequest.basicAuth(request, options.user, password ?? ""),
            )
            .pipe(Effect.mapError((cause) => refused(cause)));
          const body = (yield* response.json.pipe(
            Effect.mapError((cause) => refused(cause, `status ${response.status}`)),
          )) as {
            readonly data?: {
              readonly fields: ReadonlyArray<string>;
              readonly values: ReadonlyArray<ReadonlyArray<unknown>>;
            };
            readonly errors?: ReadonlyArray<{ readonly code: string; readonly message: string }>;
          };
          const [error] = body.errors ?? [];
          if (error) return yield* refused(body, `${error.code}: ${error.message}`);
          const { fields = [], values = [] } = body.data ?? {};
          return values.map((row) => Object.fromEntries(fields.map((field, i) => [field, row[i]])));
        }),
      };
    }),
  );
