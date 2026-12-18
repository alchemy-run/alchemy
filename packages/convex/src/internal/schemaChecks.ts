// Alchemy modifications are licensed under Apache-2.0.
// This file includes third-party code; see /THIRD_PARTY_LICENSES.md.
// Ported from convex 1.48.0, src/cli/lib/checkForLargeIndexDeletion.ts,
// checkForLargeIndexBackfill.ts and checkForStagedValidatorDeletion.ts.
// These files are the same in convex 1.51.1.
import type * as Push from "@distilled.cloud/convex/unstable/functions";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** The table size from which `convex deploy` asks before it drops or builds an index. */
const LARGE_TABLE_DOCUMENTS = 100_000;

// Distilled validates the component response but models each index as
// Schema.Unknown. Check the fields used below before comparing table sizes.
const validIndexes = Schema.is(
  Schema.Array(
    Schema.Struct({
      name: Schema.String,
      change: Schema.Literals(["added", "identical", "enabled", "disabled", "dropped"]),
      needsBackfill: Schema.Boolean,
      staged: Schema.optional(Schema.Boolean),
      numDocs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    }),
  ),
);

export const hasValidIndexes = (evaluation: Push.EvaluateSchemaResponse) =>
  Object.values(evaluation.componentSchemaEvaluations).every((component) =>
    validIndexes(component?.indexes),
  );

interface IndexOnLargeTable {
  /** The component of the index. Empty for the app. */
  readonly componentPath: string;
  /** `<table>.<index>`. */
  readonly name: string;
  /** The number of documents in the table. */
  readonly documents: number;
}

export interface DiscardedValidator {
  /** The component of the table. Empty for the app. */
  readonly componentPath: string;
  readonly tableName: string;
}

/** The push drops an index of a large table. Nothing was pushed. */
export class LargeIndexDeletion extends Data.TaggedError("LargeIndexDeletion")<{
  readonly message: string;
  readonly indexes: ReadonlyArray<IndexOnLargeTable>;
}> {}

/** The push adds an index to a large table, and the deploy would wait for its backfill. Nothing was pushed. */
export class LargeIndexBackfill extends Data.TaggedError("LargeIndexBackfill")<{
  readonly message: string;
  readonly indexes: ReadonlyArray<IndexOnLargeTable>;
}> {}

/** The push discards the validation of a staged validator. Nothing was pushed. */
export class StagedValidatorDeletion extends Data.TaggedError("StagedValidatorDeletion")<{
  readonly message: string;
  readonly tables: ReadonlyArray<DiscardedValidator>;
}> {}

const inComponent = (componentPath: string, name: string) =>
  componentPath === "" ? name : `${componentPath}:${name}`;

const listed = (indexes: ReadonlyArray<IndexOnLargeTable>) =>
  indexes
    .map((index) => {
      const name = inComponent(index.componentPath, index.name);
      return `${name} (${index.documents} documents)`;
    })
    .join(", ");

/** Fails for a push that `convex deploy` stops without a terminal. A check that a prop allows does not run. */
export const checkSchema = Effect.fn(function* (
  evaluation: Push.EvaluateSchemaResponse,
  options: {
    readonly url: string;
    readonly skipLargeIndexesCheck: boolean;
    readonly allowUnstagingSchema: boolean;
  },
) {
  const { url } = options;
  const dropped: IndexOnLargeTable[] = [];
  const blocking: IndexOnLargeTable[] = [];
  const tables: DiscardedValidator[] = [];
  for (const [componentPath, prediction] of Object.entries(evaluation.componentSchemaEvaluations)) {
    if (!prediction) continue;
    if (!options.allowUnstagingSchema) {
      for (const { tableName } of prediction.discardedStagedValidators ?? []) {
        tables.push({ componentPath, tableName });
      }
    }
    if (options.skipLargeIndexesCheck) continue;
    for (const index of prediction.indexes) {
      if (index.numDocs < LARGE_TABLE_DOCUMENTS) continue;
      const entry = { componentPath, name: index.name, documents: index.numDocs };
      if (index.change === "dropped") dropped.push(entry);
      // Staged indexes backfill in the background without blocking the push.
      else if (
        index.needsBackfill &&
        !index.staged &&
        (index.change === "added" || index.change === "enabled")
      ) {
        blocking.push(entry);
      }
    }
  }
  if (dropped.length > 0) {
    return yield* new LargeIndexDeletion({
      indexes: dropped,
      message: `This push drops indexes of tables with ${LARGE_TABLE_DOCUMENTS} documents or more on ${url}: ${listed(dropped)}. The documents stay, but a dropped index must be backfilled again to get it back. Set skipLargeIndexesCheck to allow it.`,
    });
  }
  if (blocking.length > 0) {
    return yield* new LargeIndexBackfill({
      indexes: blocking,
      message: `This push adds indexes to tables with ${LARGE_TABLE_DOCUMENTS} documents or more on ${url}: ${listed(blocking)}. The deploy would wait until each backfill ends. Mark the index as staged to backfill it in the background, or set skipLargeIndexesCheck to allow it.`,
    });
  }
  if (tables.length > 0) {
    return yield* new StagedValidatorDeletion({
      tables,
      message: `This push discards the staged schema validation of ${tables.map((table) => inComponent(table.componentPath, table.tableName)).join(", ")} on ${url}. A validator that is staged again starts its validation from zero. Set allowUnstagingSchema to allow it.`,
    });
  }
});
