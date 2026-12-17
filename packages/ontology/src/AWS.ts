import { Query } from "@alchemy.run/aws/Athena/Query";
import { WorkGroup as AthenaWorkGroup, type WorkGroup } from "@alchemy.run/aws/Athena/WorkGroup";
/**
 * An ontology on AWS: its lake's rows are written straight into an Iceberg
 * table of an S3 table bucket, and its definitions are published to the
 * Glue Data Catalog's business glossary.
 *
 * ```typescript
 * import * as OntologyAWS from "@alchemy.run/ontology/AWS";
 * ```
 *
 * @module
 */
import * as AWSBindings from "@alchemy.run/aws/AWSBindings";
import { Glossary as ZoneGlossary } from "@alchemy.run/aws/DataZone/Glossary";
import { GlossaryTerm as ZoneGlossaryTerm } from "@alchemy.run/aws/DataZone/GlossaryTerm";
import { Database as GlueDatabase, type Database } from "@alchemy.run/aws/Glue/Database";
import { Glossary as GlueGlossary } from "@alchemy.run/aws/Glue/Glossary";
import { GlossaryTerm } from "@alchemy.run/aws/Glue/GlossaryTerm";
import type { DBCluster } from "@alchemy.run/aws/Neptune/DBCluster";
import {
  ExecuteOpenCypherQuery,
  type ExecuteOpenCypherQueryOptions,
} from "@alchemy.run/aws/Neptune/ExecuteOpenCypherQuery";
import { ExecuteQuery } from "@alchemy.run/aws/NeptuneGraph/ExecuteQuery";
import type { Graph } from "@alchemy.run/aws/NeptuneGraph/Graph";
import type { Cluster } from "@alchemy.run/aws/Redshift/Cluster";
import { Statements } from "@alchemy.run/aws/RedshiftData/Statements";
import type { Workgroup } from "@alchemy.run/aws/RedshiftServerless/Workgroup";
import { Bucket as S3Bucket, type Bucket } from "@alchemy.run/aws/S3/Bucket";
import { CatalogIntegration } from "@alchemy.run/aws/S3Tables/CatalogIntegration";
import { Namespace } from "@alchemy.run/aws/S3Tables/Namespace";
import { PutRows } from "@alchemy.run/aws/S3Tables/PutRows";
import {
  type IcebergSchemaField,
  Table as S3Table,
  type Table,
} from "@alchemy.run/aws/S3Tables/Table";
import { TableBucket } from "@alchemy.run/aws/S3Tables/TableBucket";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { termOf } from "./Expression.ts";
import * as Lake from "./Lake.ts";
import { describe } from "./Manchester.ts";
import * as PropertyGraph from "./PropertyGraph.ts";
import { StoreError } from "./Store.ts";
import type { Terms } from "./Vocabulary.ts";

/** The rows of a Neptune openCypher result document. */
const rowsOf = (query: string, text: string) =>
  Effect.try({
    try: () =>
      (JSON.parse(text) as { readonly results?: ReadonlyArray<PropertyGraph.Row> }).results ?? [],
    catch: (cause) =>
      new StoreError({ message: `Neptune answered ${query} with what is not JSON.`, cause }),
  });

/**
 * A `PropertyGraph.Database` on a Neptune Analytics graph: the store's
 * openCypher runs through the graph's `ExecuteQuery`.
 *
 * **Example:** Keep the bank's facts in Neptune
 * ```typescript
 * const graph = yield* AWS.NeptuneGraph.Graph("Bank", { provisionedMemory: 16 });
 *
 * export const BankStore = PropertyGraph.Store(BankOntology).pipe(
 *   Layer.provide(OntologyAWS.Neptune(graph)),
 *   Layer.provide(AWS.NeptuneGraph.ExecuteQueryHttp),
 * );
 * ```
 *
 * @layer
 * @provides PropertyGraph.Database
 * @peer @alchemy.run/aws
 * @product Neptune Analytics
 */
export const Neptune = <E = never, R = never>(
  graph: Graph | Effect.Effect<Graph, E, R>,
): Layer.Layer<PropertyGraph.Database, E, ExecuteQuery | R> =>
  Layer.effect(
    PropertyGraph.Database,
    Effect.gen(function* () {
      const executeQuery = yield* ExecuteQuery(Effect.isEffect(graph) ? yield* graph : graph);
      return {
        query: (query, parameters) =>
          executeQuery({ queryString: query, language: "OPEN_CYPHER", parameters }).pipe(
            Effect.flatMap((response) => response.payload.pipe(Stream.decodeText, Stream.mkString)),
            Effect.mapError(
              (cause) => new StoreError({ message: `Neptune refused: ${query}`, cause }),
            ),
            Effect.flatMap((text) => rowsOf(query, text)),
          ),
      };
    }),
  );

/**
 * A `PropertyGraph.Database` on a Neptune database cluster: the store's
 * openCypher runs over the cluster's HTTPS endpoint, which is reached only
 * from inside the cluster's VPC.
 *
 * **Example:** Keep the bank's facts in a Neptune cluster
 * ```typescript
 * const cluster = yield* AWS.Neptune.DBCluster("Bank", {
 *   dbSubnetGroupName: subnets.dbSubnetGroupName,
 *   vpcSecurityGroupIds,
 *   enableIAMDatabaseAuthentication: true,
 *   serverlessV2ScalingConfiguration: { minCapacity: 1, maxCapacity: 2.5 },
 * });
 * yield* AWS.Neptune.DBInstance("BankWriter", {
 *   dbClusterIdentifier: cluster.dbClusterIdentifier,
 *   dbInstanceClass: "db.serverless",
 * });
 *
 * export const BankStore = PropertyGraph.Store(BankOntology).pipe(
 *   Layer.provide(
 *     // The Function joins the cluster's VPC, which is the only way in.
 *     OntologyAWS.NeptuneCluster(cluster, { subnetIds, securityGroupIds }),
 *   ),
 *   Layer.provide(AWS.Neptune.ExecuteOpenCypherQueryHttp),
 * );
 * ```
 *
 * @layer
 * @provides PropertyGraph.Database
 * @peer @alchemy.run/aws
 * @product Neptune
 */
export const NeptuneCluster = <E = never, R = never>(
  cluster: DBCluster | Effect.Effect<DBCluster, E, R>,
  options: ExecuteOpenCypherQueryOptions = {},
): Layer.Layer<PropertyGraph.Database, E, ExecuteOpenCypherQuery | R> =>
  Layer.effect(
    PropertyGraph.Database,
    Effect.gen(function* () {
      const execute = yield* ExecuteOpenCypherQuery(
        Effect.isEffect(cluster) ? yield* cluster : cluster,
        options,
      );
      return {
        query: (query, parameters) =>
          execute({ openCypherQuery: query, parameters }).pipe(
            Effect.mapError(
              (cause) => new StoreError({ message: `Neptune refused: ${query}`, cause }),
            ),
            Effect.map((response) => (response.results ?? []) as ReadonlyArray<PropertyGraph.Row>),
          ),
      };
    }),
  );

/**
 * The columns of a lake's table, as an S3 table's schema: one per field of
 * `Lake.Row`.
 *
 * **Example:** The table of statements
 * ```typescript
 * export const Facts = AWS.S3Tables.Table("Facts", {
 *   tableBucket: bucket.tableBucketArn,
 *   namespace: "bank",
 *   name: "facts",
 *   schema: { fields: OntologyAWS.columns },
 * });
 * ```
 */
export const columns: Array<IcebergSchemaField> = [
  { name: "term", type: "string", required: true },
  { name: "subject", type: "string", required: true },
  { name: "op", type: "string", required: true },
  { name: "text", type: "string" },
  { name: "integer", type: "long" },
  { name: "decimal", type: "double" },
  { name: "boolean", type: "boolean" },
  { name: "seq", type: "long", required: true },
  { name: "at", type: "long", required: true },
];

/**
 * A `Lake.Writer` that puts the lake's rows into an S3 table. S3 Tables
 * checks each row against the table's columns and commits them as Iceberg
 * data, usually within a minute.
 *
 * A projection delivers a row at least once, and the lake's views read a
 * row written twice as one.
 *
 * **Example:** The Layer that writes an account's statements
 * ```typescript
 * export const AccountHistoryLive = Lake.toLayer(AccountHistory, BankOntology).pipe(
 *   Layer.provide(OntologyAWS.Writer(Facts)),
 *   Layer.provide(AWS.S3Tables.PutRowsHttp),
 * );
 * ```
 *
 * @layer
 * @provides Lake.Writer
 * @peer @alchemy.run/aws
 * @product S3 Tables
 */
export const Writer = <E = never, R = never>(
  table: Table | Effect.Effect<Table, E, R>,
): Layer.Layer<Lake.Writer, E, PutRows | R> =>
  Layer.effect(
    Lake.Writer,
    Effect.gen(function* () {
      const putRows = yield* PutRows(Effect.isEffect(table) ? yield* table : table);
      const encoder = new TextEncoder();
      return {
        write: (rows) =>
          putRows({
            payloadFormat: "JSON",
            // One row to a line.
            payload: encoder.encode(rows.map((row) => JSON.stringify(row)).join("\n")),
          }).pipe(
            Effect.asVoid,
            Effect.mapError(
              (cause) => new Lake.WriteError({ message: `S3 Tables refused the rows.`, cause }),
            ),
          ),
      };
    }),
  );

/**
 * An ontology as a business glossary of the Glue Data Catalog: one glossary
 * named after the ontology, and a term for each of its classes and
 * properties. A term's short description is the term's own `description`,
 * and its long description is the definition as `Ontology.describe` writes
 * it, so whoever searches the catalog reads what the code means.
 *
 * Declare it in a stack. A term added to the ontology is a term added on
 * the next deploy, and one taken out is deleted.
 *
 * **Example:** Publish the bank's definitions
 * ```typescript
 * const glossary = yield* OntologyAWS.Glossary(BankOntology, {
 *   description: "What the bank's words mean.",
 * });
 * ```
 */
export const Glossary = Effect.fn(function* (
  ontology: Terms,
  props: {
    /**
     * The glossary's name.
     * @default the ontology's name
     */
    readonly name?: string;
    /** What the glossary covers. */
    readonly description?: string;
  } = {},
) {
  const { name, classes, properties } = termOf(ontology);
  const glossary = yield* GlueGlossary(`${name}Glossary`, {
    name: props.name ?? name,
    description: props.description,
  });
  for (const term of [...classes.values(), ...properties.values()]) {
    yield* GlossaryTerm(`${name}-${term.name}`, {
      glossary: glossary.glossaryId,
      name: term.name,
      shortDescription: term.annotations.description?.slice(0, 1024),
      // Glue keeps 4096 characters of a definition.
      longDescription: describe(term).slice(0, 4096),
    });
  }
  return glossary;
});

/**
 * Publish an ontology to an Amazon DataZone business glossary, where a
 * domain's people search for data: a glossary named after the ontology in a
 * project of the domain, and in it a term for each class and property. A
 * term's short description is the term's own `description`, and its long
 * description the definition as `Ontology.describe` writes it.
 *
 * Declare it in a stack. A term added to the ontology is added to the
 * glossary on the next deploy, and one taken out is deleted.
 *
 * **Example:** Publish the bank's definitions to a domain
 * ```typescript
 * const domain = yield* AWS.DataZone.Domain("Governance", {});
 * const project = yield* AWS.DataZone.Project("Bank", { domainId: domain.domainId });
 *
 * const glossary = yield* OntologyAWS.DataZoneGlossary(BankOntology, {
 *   domainId: domain.domainId,
 *   projectId: project.projectId,
 *   description: Redacted.make("What the bank's words mean."),
 * });
 * ```
 */
export const DataZoneGlossary = Effect.fn(function* (
  ontology: Terms,
  props: {
    /** The domain the glossary is in. */
    readonly domainId: Input<string>;
    /** The project of the domain that owns the glossary. */
    readonly projectId: Input<string>;
    /**
     * The glossary's name.
     * @default the ontology's name
     */
    readonly name?: Redacted.Redacted<string>;
    /** What the glossary covers. */
    readonly description?: Redacted.Redacted<string>;
  },
) {
  const { name, classes, properties } = termOf(ontology);
  const glossary = yield* ZoneGlossary(`${name}DataZoneGlossary`, {
    domainId: props.domainId,
    projectId: props.projectId,
    name: props.name ?? Redacted.make(name),
    description: props.description,
  });
  for (const term of [...classes.values(), ...properties.values()]) {
    yield* ZoneGlossaryTerm(`${name}-DataZone-${term.name}`, {
      domainId: props.domainId,
      glossaryId: glossary.glossaryId,
      // DataZone marks a term's name and definitions sensitive; they come
      // from the ontology here.
      name: Redacted.make(term.name),
      shortDescription:
        term.annotations.description === undefined
          ? undefined
          : Redacted.make(term.annotations.description.slice(0, 1024)),
      // DataZone keeps 4096 characters of a definition.
      longDescription: Redacted.make(describe(term).slice(0, 4096)),
    });
  }
  return glossary;
});

/**
 * An ontology's data lake on AWS, declared whole: an S3 table bucket with
 * the table the lake's rows are written to, the account's catalog
 * integration and the Glue databases Athena reads it through, and an Athena
 * workgroup with the Bucket its results go to.
 *
 * The table's columns are the lake's own, so there is nothing to choose:
 * the namespace is named after the ontology and the table is `facts`.
 *
 * Declare it in a stack, or in the Function that writes or reads the lake.
 *
 * **Example:** The bank's lake
 * ```typescript
 * const lake = yield* OntologyAWS.DataLake(BankOntology);
 *
 * // rows in
 * export const AccountHistoryLive = Lake.toLayer(AccountHistory, BankOntology).pipe(
 *   Layer.provide(OntologyAWS.Writer(lake.table)),
 *   Layer.provide(AWS.S3Tables.PutRowsHttp),
 * );
 *
 * // answers out
 * export const BankLake = Lake.EngineStore(BankOntology).pipe(
 *   Layer.provide(OntologyAWS.Athena(lake)),
 *   Layer.provide(AWS.Athena.QueryHttp),
 * );
 * ```
 */
export const DataLake = Effect.fn(function* (ontology: Terms) {
  const { name } = termOf(ontology);
  // Athena sees only lowercase names through the catalog.
  const namespaceName = name.toLowerCase().replaceAll(/[^a-z0-9_]/g, "_");

  yield* CatalogIntegration(`${name}Catalog`);
  const bucket = yield* TableBucket(`${name}Lake`, {});
  const namespace = yield* Namespace(`${name}Namespace`, {
    tableBucket: bucket.tableBucketArn,
    namespace: namespaceName,
  });
  const table = yield* S3Table(`${name}Facts`, {
    tableBucket: bucket.tableBucketArn,
    namespace: namespace.namespace,
    name: "facts",
    schema: { fields: columns },
  });
  // Athena makes no view over the table buckets' catalog: a link names the
  // namespace in the default one.
  const link = yield* GlueDatabase(`${name}Link`, {
    targetDatabase: {
      // arn:aws:s3tables:<region>:<account>:bucket/<name>
      catalogId: bucket.tableBucketArn.pipe(
        Output.map((arn) => `${arn.split(":")[4]}:s3tablescatalog/${arn.split("/")[1]}`),
      ),
      databaseName: namespace.namespace,
    },
  });
  const views = yield* GlueDatabase(`${name}Views`, {});
  const results = yield* S3Bucket(`${name}Results`, { forceDestroy: true });
  const workGroup = yield* AthenaWorkGroup(`${name}Queries`, {
    outputLocation: Output.interpolate`s3://${results.bucketName}/`,
    enforceWorkGroupConfiguration: true,
  });
  return { bucket, namespace, table, link, views, results, workGroup };
});

/**
 * A `Lake.Engine` on Athena: the lake's views are views of a Glue
 * database, and each read of the store is a query Athena runs in the
 * lake's workgroup.
 *
 * Athena has no recursion, so an ontology with a transitive property is
 * refused when its store is built.
 *
 * **Example:** Ask Athena what the lake holds
 * ```typescript
 * const lake = yield* OntologyAWS.DataLake(BankOntology);
 *
 * export const BankLake = Lake.EngineStore(BankOntology).pipe(
 *   Layer.provide(OntologyAWS.Athena(lake)),
 *   Layer.provide(AWS.Athena.QueryHttp),
 * );
 * ```
 *
 * @layer
 * @provides Lake.Engine
 * @peer @alchemy.run/aws
 * @product Athena
 */
export const Athena = (options: {
  /** The workgroup the queries run in. */
  readonly workGroup: WorkGroup;
  /** The Bucket the workgroup writes results to. */
  readonly results: Bucket;
  /** The S3 table the lake's rows are in. */
  readonly table: Table;
  /**
   * A resource link to the table's namespace: the name Athena reads and
   * writes the table by.
   */
  readonly link: Database;
  /** The Glue database the lake's views are made in. */
  readonly views: Database;
}): Layer.Layer<Lake.Engine, never, Query> =>
  Layer.effect(
    Lake.Engine,
    Effect.gen(function* () {
      const runQuery = yield* Query(options.workGroup, options.results);
      const database = yield* options.views.databaseName;
      const { table, link } = options;
      const linkName = yield* link.databaseName;
      const tableName = yield* table.name;
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const bind = yield* AWSBindings.Bind;
        // arn:aws:glue:<region>:<account>:database/<name>
        const glue = options.views.databaseArn.pipe(
          Output.map((arn) => arn.slice(0, arn.indexOf(":database/"))),
        );
        yield* bind`Ontology.Athena(${table}, ${link}, ${options.views})`({
          policyStatements: [
            {
              // Athena reads and writes the table as whoever asks.
              Effect: "Allow",
              Action: [
                "s3tables:GetTableBucket",
                "s3tables:GetNamespace",
                "s3tables:GetTable",
                "s3tables:GetTableData",
                "s3tables:GetTableMetadataLocation",
                "s3tables:PutTableData",
                "s3tables:UpdateTableMetadataLocation",
              ],
              Resource: [table.tableBucketArn, Output.interpolate`${table.tableBucketArn}/*`],
            },
            {
              // The table's bucket, namespace and table, as the catalog names them.
              Effect: "Allow",
              Action: ["glue:GetCatalog", "glue:GetDatabase", "glue:GetTable", "glue:UpdateTable"],
              Resource: [
                link.databaseArn,
                Output.interpolate`${glue}:table/${link.databaseName}/*`,
                Output.interpolate`${glue}:catalog/s3tablescatalog`,
                Output.interpolate`${glue}:catalog/s3tablescatalog/*`,
                Output.interpolate`${glue}:database/s3tablescatalog/*`,
                Output.interpolate`${glue}:table/s3tablescatalog/*`,
              ],
            },
            {
              // The lake's views are tables of the views' database.
              Effect: "Allow",
              Action: ["glue:CreateTable", "glue:UpdateTable", "glue:DeleteTable"],
              Resource: [
                Output.interpolate`${glue}:catalog`,
                options.views.databaseArn,
                Output.interpolate`${glue}:table/${options.views.databaseName}/*`,
              ],
            },
          ],
        });
      }
      return {
        dialect: "trino" as const,
        table: Effect.all([linkName, tableName]).pipe(
          Effect.map(([database, name]) => `"${database}"."${name}"`),
        ),
        query: Effect.fn(function* (sql: string) {
          const result = yield* runQuery({
            QueryString: sql,
            QueryExecutionContext: { Database: yield* database },
          }).pipe(
            Effect.mapError(
              (cause) =>
                new StoreError({
                  message: `Athena refused${cause._tag === "AthenaQueryFailed" && cause.reason ? ` (${cause.reason})` : ""}: ${sql}`,
                  cause,
                }),
            ),
          );
          const { columns } = result;
          // A SELECT's first row repeats its column names.
          const rows = result.rows[0]?.every((cell, i) => cell === columns[i])
            ? result.rows.slice(1)
            : result.rows;
          return rows.map((row) =>
            Object.fromEntries(columns.map((column, i) => [column, row[i]])),
          );
        }),
      };
    }),
  );

/** What one cell of a Redshift result holds. */
const cellOf = (field: {
  readonly isNull?: boolean | undefined;
  readonly booleanValue?: boolean | undefined;
  readonly longValue?: number | undefined;
  readonly doubleValue?: number | undefined;
  readonly stringValue?: string | undefined;
}): unknown =>
  field.isNull === true
    ? null
    : (field.booleanValue ?? field.longValue ?? field.doubleValue ?? field.stringValue ?? null);

/**
 * A `Lake.Engine` on Redshift, over the Redshift Data API, for a Serverless
 * workgroup or a provisioned cluster: every statement is a row of one table, and the tables and class views are views
 * Redshift answers over it.
 *
 * Redshift takes a recursive query only at the top of a statement, so an
 * ontology with a transitive property is refused when its store is built.
 * Redshift also refuses a subquery that reads its outer row through a
 * union, which is what `Ontology.only` over a property derived from a chain
 * compiles to: that read fails with Redshift's own error. `Ontology.some`
 * and the counts over such a property are answered.
 *
 * **Example:** Keep the bank's facts in Redshift
 * ```typescript
 * const namespace = yield* AWS.RedshiftServerless.Namespace("BankNamespace", {
 *   dbName: "dev",
 *   manageAdminPassword: true,
 * });
 * const workgroup = yield* AWS.RedshiftServerless.Workgroup("BankWorkgroup", {
 *   namespaceName: namespace.namespaceName,
 *   baseCapacity: 8,
 * });
 *
 * export const BankStore = Lake.EngineStore(BankOntology).pipe(
 *   Layer.provide(OntologyAWS.Redshift(workgroup)),
 *   Layer.provide(AWS.RedshiftData.StatementsHttp),
 * );
 * ```
 *
 * **Example:** Keep them in a provisioned cluster
 * ```typescript
 * const cluster = yield* AWS.Redshift.Cluster("BankCluster", { manageMasterPassword: true });
 *
 * export const BankStore = Lake.EngineStore(BankOntology).pipe(
 *   Layer.provide(OntologyAWS.Redshift(cluster)),
 *   Layer.provide(AWS.RedshiftData.StatementsHttp),
 * );
 * ```
 *
 * @layer
 * @provides Lake.Engine
 * @peer @alchemy.run/aws
 * @product Redshift
 */
export const Redshift = (
  workgroup: Workgroup | Cluster,
  options: {
    /**
     * The database the table and views are in.
     * @default "dev", or the cluster's own database
     */
    readonly database?: string;
  } = {},
): Layer.Layer<Lake.Engine, never, Statements> =>
  Layer.effect(
    Lake.Engine,
    Effect.gen(function* () {
      const statements = yield* Statements(workgroup, { database: options.database });
      return {
        dialect: "redshift" as const,
        query: Effect.fn(function* (sql: string) {
          const refused = (cause: unknown, detail?: string) =>
            new StoreError({
              message: `Redshift refused${detail ? ` (${detail})` : ""}: ${sql}`,
              cause,
            });
          const { Id } = yield* statements
            .execute({ Sql: sql })
            .pipe(Effect.mapError((cause) => refused(cause)));
          const done = yield* statements.describe(Id!).pipe(
            Effect.mapError((cause) => refused(cause)),
            Effect.repeat({
              schedule: Schedule.spaced("300 millis"),
              until: (described) =>
                described.Status === "FINISHED" ||
                described.Status === "FAILED" ||
                described.Status === "ABORTED",
              times: 400,
            }),
          );
          if (done.Status !== "FINISHED") return yield* refused(done, done.Error ?? done.Status);
          if (done.HasResultSet !== true) return [];
          const rows: Array<Record<string, unknown>> = [];
          let token: string | undefined;
          do {
            const page = yield* statements
              .getResult(Id!, token)
              .pipe(Effect.mapError((cause) => refused(cause)));
            const names = (page.ColumnMetadata ?? []).map((column) => column.name ?? "");
            for (const record of page.Records) {
              rows.push(Object.fromEntries(record.map((field, i) => [names[i]!, cellOf(field)])));
            }
            token = page.NextToken;
          } while (token !== undefined);
          return rows;
        }),
      };
    }),
  );
