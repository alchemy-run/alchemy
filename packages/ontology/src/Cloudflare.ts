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
import type { Stream } from "@alchemy.run/cloudflare/Pipelines/Stream";
import { WriteStream } from "@alchemy.run/cloudflare/Pipelines/WriteStream";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Lake from "./Lake.ts";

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
