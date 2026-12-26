/**
 * An ontology on Google Cloud: its lake's rows are streamed into a BigQuery
 * table, BigQuery answers what the lake holds, and its definitions are
 * published to Dataplex Universal Catalog's business glossary.
 *
 * ```typescript
 * import * as OntologyGCP from "@alchemy.run/ontology/GCP";
 * ```
 *
 * @module
 */
import { Dataset } from "@alchemy.run/gcp/BigQuery/Dataset";
import { InsertAll } from "@alchemy.run/gcp/BigQuery/InsertAll";
import { Query } from "@alchemy.run/gcp/BigQuery/Query";
import { decodeRows } from "@alchemy.run/gcp/BigQuery/Rows";
import { Table, type TableField } from "@alchemy.run/gcp/BigQuery/Table";
import { Connection } from "@alchemy.run/gcp/BigQueryConnection/Connection";
import { GlossariesTerm } from "@alchemy.run/gcp/Dataplex/GlossariesTerm";
import { Glossary as DataplexGlossary } from "@alchemy.run/gcp/Dataplex/Glossary";
import * as GCPBindings from "@alchemy.run/gcp/GCPBindings";
import { grantFor } from "@alchemy.run/gcp/HttpBinding";
import { Member } from "@alchemy.run/gcp/IAM/Member";
import type { Database } from "@alchemy.run/gcp/Spanner/Database";
import { ExecuteDml } from "@alchemy.run/gcp/Spanner/ExecuteDml";
import { ExecuteSql } from "@alchemy.run/gcp/Spanner/ExecuteSql";
import { UpdateDdl } from "@alchemy.run/gcp/Spanner/UpdateDdl";
import { Bucket } from "@alchemy.run/gcp/Storage/Bucket";
import * as Output from "alchemy/Output";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { termOf } from "./Expression.ts";
import * as Lake from "./Lake.ts";
import { describe } from "./Manchester.ts";
import { make, NotCompilable } from "./Sql.ts";
import { compile, render } from "./SqlCompile.ts";
import { StoreError } from "./Store.ts";
import type { Ontology, StoreKey, Terms } from "./Vocabulary.ts";

/**
 * The columns of a lake's table, as a BigQuery table's schema: one per
 * field of `Lake.Row`.
 */
export const columns: Array<TableField> = [
  { name: "term", type: "STRING", mode: "REQUIRED" },
  { name: "subject", type: "STRING", mode: "REQUIRED" },
  { name: "op", type: "STRING", mode: "REQUIRED" },
  { name: "text", type: "STRING" },
  { name: "integer", type: "INTEGER" },
  { name: "decimal", type: "FLOAT" },
  { name: "boolean", type: "BOOLEAN" },
  { name: "seq", type: "INTEGER", mode: "REQUIRED" },
  { name: "at", type: "INTEGER", mode: "REQUIRED" },
];

/**
 * An ontology's data lake in BigQuery, declared whole: a dataset named
 * after the ontology, and in it the table the lake's rows are written to.
 * The lake's views are made in the same dataset.
 *
 * **Example:** The bank's lake
 * ```typescript
 * const lake = yield* OntologyGCP.DataLake(BankOntology, { location: "US" });
 *
 * // rows in
 * export const AccountHistoryLive = Lake.toLayer(AccountHistory, BankOntology).pipe(
 *   Layer.provide(OntologyGCP.Writer(lake.table)),
 *   Layer.provide(GCP.BigQuery.InsertAllHttp),
 * );
 *
 * // answers out
 * export const BankLake = Lake.EngineStore(BankOntology).pipe(
 *   Layer.provide(OntologyGCP.BigQuery(lake)),
 *   Layer.provide(GCP.BigQuery.QueryHttp),
 * );
 * ```
 */
export const DataLake = Effect.fn(function* (
  ontology: Terms,
  props: {
    /**
     * Where the dataset is kept (`US`, `EU`, `us-central1`, …).
     * @default BigQuery's own default
     */
    readonly location?: string;
    /**
     * Keep the table as Iceberg files in a Cloud Storage bucket, so other
     * engines read the same lake. BigQuery reads and writes it as before.
     * @default false
     */
    readonly iceberg?: boolean;
    /**
     * Delete the tables and views in the dataset, and the files of an
     * Iceberg lake, when they are destroyed.
     * @default false
     */
    readonly forceDestroy?: boolean;
  } = {},
) {
  const { name } = termOf(ontology);
  const dataset = yield* Dataset(`${name}Lake`, {
    location: props.location,
    forceDestroy: props.forceDestroy,
  });
  if (props.iceberg !== true) {
    const table = yield* Table(`${name}Facts`, {
      datasetId: dataset.datasetId,
      tableId: "facts",
      schema: columns,
    });
    return { dataset, table, bucket: undefined, connection: undefined };
  }
  const bucket = yield* Bucket(`${name}Files`, {
    location: props.location,
    forceDestroy: props.forceDestroy,
  });
  const connection = yield* Connection(`${name}Connection`, {
    location: props.location,
    cloudResource: {},
  });
  // BigQuery writes the table's files as the connection's service account.
  const grant = yield* Member(`${name}ConnectionFiles`, {
    kind: "storage.bucket",
    name: bucket.bucketName,
    role: "roles/storage.objectAdmin",
    member: Output.interpolate`serviceAccount:${connection.serviceAccountId}`,
  });
  const table = yield* Table(`${name}Facts`, {
    datasetId: dataset.datasetId,
    tableId: "facts",
    schema: columns,
    biglakeConfiguration: {
      connectionId: connection.name,
      // The table is made once the connection may write the bucket.
      storageUri: Output.interpolate`gs://${grant.name}/facts/`,
    },
  });
  return { dataset, table, bucket, connection };
});

/**
 * A `Lake.Writer` that streams the lake's rows into a BigQuery table.
 *
 * A projection delivers a row at least once. Each row is sent with an
 * insert id of its term, subject and place, so BigQuery drops one sent
 * twice in a short while, and the lake's views read one written twice as
 * one.
 *
 * **Example:** The Layer that writes an account's statements
 * ```typescript
 * export const AccountHistoryLive = Lake.toLayer(AccountHistory, BankOntology).pipe(
 *   Layer.provide(OntologyGCP.Writer(lake.table)),
 *   Layer.provide(GCP.BigQuery.InsertAllHttp),
 * );
 * ```
 *
 * @layer
 * @provides Lake.Writer
 * @peer @alchemy.run/gcp
 * @product BigQuery
 */
export const Writer = <E = never, R = never>(
  table: Table | Effect.Effect<Table, E, R>,
): Layer.Layer<Lake.Writer, E, InsertAll | R> =>
  Layer.effect(
    Lake.Writer,
    Effect.gen(function* () {
      const insertAll = yield* InsertAll(Effect.isEffect(table) ? yield* table : table);
      return {
        write: (rows) =>
          insertAll({
            rows: rows.map((row) => ({
              insertId: `${row.term}/${row.subject}/${row.seq}`,
              json: row,
            })),
          }).pipe(
            Effect.mapError(
              (cause) => new Lake.WriteError({ message: `BigQuery refused the rows.`, cause }),
            ),
            Effect.flatMap((response) =>
              (response.insertErrors ?? []).length > 0
                ? Effect.fail(
                    new Lake.WriteError({
                      message: `BigQuery refused ${response.insertErrors!.length} of the rows.`,
                      cause: response.insertErrors,
                    }),
                  )
                : Effect.void,
            ),
          ),
      };
    }),
  );

/**
 * A `Lake.Engine` on BigQuery: the lake's views are views of the lake's
 * dataset, and each read of the store is a query job.
 *
 * BigQuery takes a recursive query only at the top of a statement, so an
 * ontology with a transitive property is refused when its store is built.
 *
 * **Example:** Ask BigQuery what the lake holds
 * ```typescript
 * export const BankLake = Lake.EngineStore(BankOntology).pipe(
 *   Layer.provide(OntologyGCP.BigQuery(lake)),
 *   Layer.provide(GCP.BigQuery.QueryHttp),
 * );
 * ```
 *
 * @layer
 * @provides Lake.Engine
 * @peer @alchemy.run/gcp
 * @product BigQuery
 */
export const BigQuery = (options: {
  /** The dataset the lake's table is in, and its views are made in. */
  readonly dataset: Dataset;
}): Layer.Layer<Lake.Engine, never, Query> =>
  Layer.effect(
    Lake.Engine,
    Effect.gen(function* () {
      const { dataset } = options;
      const runQuery = yield* Query(dataset);
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const bind = yield* GCPBindings.Bind;
        // The views are made, and the store's own writes land, in the dataset.
        yield* bind`Ontology.BigQuery(${dataset})`({
          iam: [
            grantFor({ role: "roles/bigquery.dataEditor", on: "bigquery.dataset" }, dataset.name),
          ],
        });
      }
      const project = yield* dataset.project;
      const datasetId = yield* dataset.datasetId;
      return {
        dialect: "bigquery" as const,
        schema: Effect.all([project, datasetId]).pipe(Effect.map(([p, d]) => `${p}.${d}`)),
        query: Effect.fn(function* (sql: string) {
          const response = yield* runQuery({ query: sql, timeoutMs: 120_000 }).pipe(
            Effect.mapError(
              (cause) =>
                new StoreError({
                  message: `BigQuery refused${"message" in cause && cause.message ? ` (${String(cause.message)})` : ""}: ${sql}`,
                  cause,
                }),
            ),
          );
          if (response.jobComplete !== true) {
            return yield* new StoreError({
              message: `BigQuery did not answer in two minutes: ${sql}`,
            });
          }
          return decodeRows(response.schema, response.rows);
          // A store's reads are asked where the store runs.
        }, Effect.provide(RuntimeContext.phantom)),
      };
    }),
  );

/**
 * An ontology's store in Cloud Spanner, laid out as a relational database
 * lays it out: each kind of thing is a table, each single-valued property a
 * column, and each defined class a view, all in one database with Spanner's
 * consistency.
 *
 * On first use it makes the tables, indexes and views in one schema change.
 * Spanner has no recursive query, so an ontology with a transitive property
 * fails the Layer with `NotCompilable`.
 *
 * **Example:** Keep the bank's facts in Spanner
 * ```typescript
 * const instance = yield* GCP.Spanner.Instance("Bank", { processingUnits: 100 });
 * const database = yield* GCP.Spanner.Database("BankFacts", { instance: instance.name });
 *
 * export const BankStore = OntologyGCP.SpannerStore(BankOntology, database).pipe(
 *   Layer.provide([
 *     GCP.Spanner.ExecuteSqlHttp,
 *     GCP.Spanner.ExecuteDmlHttp,
 *     GCP.Spanner.UpdateDdlHttp,
 *   ]),
 * );
 * ```
 *
 * @layer
 * @provides Ontology.Store
 * @peer @alchemy.run/gcp
 * @product Spanner
 */
export const SpannerStore = <Name extends string>(
  ontology: Ontology<Name, any>,
  database: Database,
  options: {
    /**
     * Make missing tables, columns, indexes and views on first use.
     * @default true
     */
    readonly setup?: boolean;
  } = {},
): Layer.Layer<StoreKey<Name>, NotCompilable, ExecuteSql | ExecuteDml | UpdateDdl> =>
  Layer.effect(
    ontology.Store,
    Effect.gen(function* () {
      const executeSql = yield* ExecuteSql(database);
      const executeDml = yield* ExecuteDml(database);
      const updateDdl = yield* UpdateDdl(database);
      const compiled = compile(ontology, "spanner");
      if (compiled.problems.length > 0) {
        return yield* new NotCompilable({
          message: `The ontology ${termOf(ontology).name} cannot be laid out in tables: ${compiled.problems.join("; ")}.`,
        });
      }
      const refused = (sql: string) => (cause: { readonly message?: unknown }) =>
        new StoreError({
          message: `Spanner refused${typeof cause.message === "string" && cause.message ? ` (${cause.message})` : ""}: ${sql}`,
          cause,
        });
      // Spanner changes its schema, writes and reads by three different calls.
      const run = Effect.fn(function* (text: string) {
        const sql = render(text, "spanner");
        if (/^\s*(CREATE|DROP|ALTER)\b/i.test(sql)) {
          yield* updateDdl([sql]).pipe(Effect.mapError(refused(sql)));
          return [];
        }
        if (/^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql)) {
          yield* executeDml([sql]).pipe(Effect.mapError(refused(sql)));
          return [];
        }
        const result = yield* executeSql({ sql }).pipe(Effect.mapError(refused(sql)));
        const fields = (result.metadata?.rowType?.fields ?? []).map((field) => field.name ?? "");
        return (result.rows ?? []).map((row) =>
          Object.fromEntries(
            fields.map((name, i) => [name, (row as ReadonlyArray<unknown>)[i] ?? null]),
          ),
        );
        // A store's statements run where the store does.
      }, Effect.provide(RuntimeContext.phantom));
      return yield* make(
        compiled,
        {
          run,
          // The one write of two statements gives the new value first.
          transaction: (effect) => effect,
          setup: (texts) => {
            const statements = texts.map((text) => render(text, "spanner"));
            return updateDdl(statements).pipe(
              Effect.mapError(refused(statements.join("; "))),
              Effect.provide(RuntimeContext.phantom),
            );
          },
        },
        options.setup ?? true,
      );
    }),
  );

/**
 * An ontology as a business glossary of Dataplex Universal Catalog: one
 * glossary named after the ontology, and a term for each of its classes and
 * properties. A term's description is the term's own `description`,
 * followed by the definition as `Ontology.describe` writes it, so whoever
 * searches the catalog reads what the code means.
 *
 * Declare it in a stack. A term added to the ontology is a term added on
 * the next deploy, and one taken out is deleted.
 *
 * **Example:** Publish the bank's definitions
 * ```typescript
 * const glossary = yield* OntologyGCP.Glossary(BankOntology, {
 *   description: "What the bank's words mean.",
 * });
 * ```
 */
export const Glossary = Effect.fn(function* (
  ontology: Terms,
  props: {
    /** What the glossary covers. */
    readonly description?: string;
    /**
     * The region the glossary is kept in.
     * @default the stack's GCP region
     */
    readonly location?: string;
  } = {},
) {
  const { name, classes, properties } = termOf(ontology);
  const glossary = yield* DataplexGlossary(`${name}Glossary`, {
    displayName: name,
    description: props.description,
    location: props.location,
  });
  const terms: Record<string, GlossariesTerm> = {};
  for (const term of [...classes.values(), ...properties.values()]) {
    terms[term.name] = yield* GlossariesTerm(`${name}-${term.name}`, {
      glossary: glossary.name,
      displayName: term.name,
      description: [term.annotations.description, describe(term)]
        .filter((part) => part !== undefined)
        .join("\n\n"),
    });
  }
  return { glossary, terms };
});
