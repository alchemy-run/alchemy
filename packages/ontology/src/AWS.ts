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
import { Glossary as GlueGlossary } from "@alchemy.run/aws/Glue/Glossary";
import { GlossaryTerm } from "@alchemy.run/aws/Glue/GlossaryTerm";
import { PutRows } from "@alchemy.run/aws/S3Tables/PutRows";
import type { IcebergSchemaField, Table } from "@alchemy.run/aws/S3Tables/Table";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { termOf } from "./Expression.ts";
import * as Lake from "./Lake.ts";
import { describe } from "./Manchester.ts";
import type { Terms } from "./Vocabulary.ts";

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
