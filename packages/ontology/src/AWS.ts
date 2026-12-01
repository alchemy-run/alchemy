/**
 * An ontology's lake on AWS: its rows are written straight into an Iceberg
 * table of an S3 table bucket.
 *
 * ```typescript
 * import * as OntologyAWS from "@alchemy.run/ontology/AWS";
 * ```
 *
 * @module
 */
import { PutRows } from "@alchemy.run/aws/S3Tables/PutRows";
import type { IcebergSchemaField, Table } from "@alchemy.run/aws/S3Tables/Table";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Lake from "./Lake.ts";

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
