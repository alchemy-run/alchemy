/**
 * An ontology's lake on Cloudflare: its rows go through a Pipelines stream
 * into an Iceberg table of an R2 Data Catalog.
 *
 * ```typescript
 * import * as OntologyCloudflare from "@alchemy.run/ontology/Cloudflare";
 * ```
 *
 * @module
 */
import { Pipeline } from "@alchemy.run/cloudflare/Pipelines/Pipeline";
import { Sink } from "@alchemy.run/cloudflare/Pipelines/Sink";
import { Stream } from "@alchemy.run/cloudflare/Pipelines/Stream";
import { WriteStream } from "@alchemy.run/cloudflare/Pipelines/WriteStream";
import { Bucket } from "@alchemy.run/cloudflare/R2/Bucket";
import { DataCatalog } from "@alchemy.run/cloudflare/R2/DataCatalog";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import { termOf } from "./Expression.ts";
import * as Lake from "./Lake.ts";
import type { Terms } from "./Vocabulary.ts";

/**
 * An ontology's data lake on Cloudflare, declared whole: an R2 Bucket with a
 * Data Catalog, the stream the lake's rows are sent to, and the pipeline
 * that commits them to the Iceberg table `facts`, in a namespace named
 * after the ontology.
 *
 * The table is Iceberg, read through the catalog's REST endpoint by any
 * engine that speaks it. Make the lake's views there with `Lake.ddl`.
 *
 * **Example:** The bank's lake
 * ```typescript
 * const lake = yield* OntologyCloudflare.DataLake(BankOntology, { token });
 *
 * export const AccountHistoryLive = Lake.toLayer(AccountHistory, BankOntology).pipe(
 *   Layer.provide(OntologyCloudflare.Writer(lake.stream)),
 *   Layer.provide(Cloudflare.Basin.WriteStreamBinding),
 * );
 * ```
 */
export const DataLake = Effect.fn(function* (
  ontology: Terms,
  props: {
    /** A Cloudflare API token that may write the R2 Data Catalog: the sink commits with it. */
    readonly token: Redacted.Redacted<string>;
    /**
     * How often the sink commits the rows it holds, in seconds.
     * @default the sink's own
     */
    readonly intervalSeconds?: number;
    /**
     * Give the stream an HTTP endpoint, for a writer that is not a Worker.
     * @default false
     */
    readonly http?: boolean;
    /**
     * Delete the Bucket's objects when it is destroyed.
     * @default false
     */
    readonly forceDestroy?: boolean;
  },
) {
  const { name } = termOf(ontology);
  const namespace = name.toLowerCase().replaceAll(/[^a-z0-9_]/g, "_");
  const bucket = yield* Bucket(`${name}Lake`, { forceDestroy: props.forceDestroy });
  const catalog = yield* DataCatalog(`${name}Catalog`, { bucket });
  const stream = yield* Stream(`${name}Statements`, {
    schema: Lake.Row,
    ...(props.http === undefined ? {} : { http: props.http }),
  });
  const sink = yield* Sink(`${name}Facts`, {
    type: "basin_catalog",
    catalog,
    table: { namespace, name: "facts" },
    ...(props.intervalSeconds === undefined
      ? {}
      : { rollingPolicy: { intervalSeconds: props.intervalSeconds } }),
    token: props.token,
  });
  const pipeline = yield* Pipeline(`${name}Pipeline`, {
    sql: Output.interpolate`INSERT INTO ${sink.name} SELECT * FROM ${stream.name}`,
  });
  return { bucket, catalog, stream, sink, pipeline, namespace };
});

/**
 * A `Lake.Writer` that sends the lake's rows to a Pipelines stream. Declare
 * the stream with `Lake.Row` as its schema, and a pipeline from it into a
 * sink on an R2 Data Catalog table: the table is the lake.
 *
 * A stream delivers a row at least once, and the lake's views read a row
 * written twice as one.
 *
 * **Example:** A stream of statements, and the Layer that writes to it
 * ```typescript
 * export const Statements = Cloudflare.Basin.Stream("Statements", { schema: Lake.Row });
 *
 * export const AccountHistoryLive = Lake.toLayer(AccountHistory, BankOntology).pipe(
 *   Layer.provide(OntologyCloudflare.Writer(Statements)),
 *   Layer.provide(Cloudflare.Basin.WriteStreamBinding),
 * );
 * ```
 *
 * **Example:** The table the stream fills
 * ```typescript
 * const bucket = yield* Cloudflare.R2.Bucket("Lake");
 * const catalog = yield* Cloudflare.Basin.Catalog("Catalog", { bucket });
 * const statements = yield* Statements;
 * const table = yield* Cloudflare.Basin.Sink("Facts", {
 *   type: "basin_catalog",
 *   catalog,
 *   table: { namespace: "bank", name: "facts" },
 *   token,
 * });
 * yield* Cloudflare.Basin.Pipeline("FactsPipeline", {
 *   sql: Output.interpolate`INSERT INTO ${table.name} SELECT * FROM ${statements.name}`,
 * });
 * ```
 *
 * @layer
 * @provides Lake.Writer
 * @peer @alchemy.run/cloudflare
 * @product Pipelines
 */
export const Writer = <E = never, R = never>(
  stream: Stream<Lake.Row> | Effect.Effect<Stream<Lake.Row>, E, R>,
): Layer.Layer<Lake.Writer, E, WriteStream | R> =>
  Layer.effect(
    Lake.Writer,
    Effect.gen(function* () {
      const statements = yield* WriteStream(stream);
      return {
        write: (rows) =>
          statements
            .send(rows)
            .pipe(
              Effect.mapError((cause) => new Lake.WriteError({ message: cause.message, cause })),
            ),
      };
    }),
  );
