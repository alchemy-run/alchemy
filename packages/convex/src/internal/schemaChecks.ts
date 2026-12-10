// Ported from convex 1.48.0, src/cli/lib/checkForLargeIndexDeletion.ts,
// checkForLargeIndexBackfill.ts and checkForStagedValidatorDeletion.ts.
// These files are the same in convex 1.51.1.
import type * as Push from "@distilled.cloud/convex/unstable/functions";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

/** The table size from which `convex deploy` asks before it drops or builds an index. */
export const LARGE_TABLE_DOCUMENTS = 100_000;

export interface IndexOnLargeTable {
  /** The component of the index. Empty for the app. */
  readonly componentPath: string;
  /** `<table>.<index>`. */
  readonly name: string;
  /** The documents in the table. Absent when the deployment could not give the size. */
  readonly documents?: number;
}

export interface DiscardedValidator {
  /** The component of the table. Empty for the app. */
  readonly componentPath: string;
  readonly tableName: string;
}

/** The push drops an index of a large table, or of a table whose size is unknown. Nothing was pushed. */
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

const predictions = (evaluation: Push.EvaluateSchemaResponse) =>
  Object.entries(evaluation.componentSchemaEvaluations).flatMap(([componentPath, prediction]) =>
    prediction === undefined ? [] : [{ componentPath, prediction }],
  );

/** The indexes that the push drops on tables with `minDocuments` documents or more. */
export const droppedIndexes = (
  evaluation: Push.EvaluateSchemaResponse,
  minDocuments: number,
): ReadonlyArray<IndexOnLargeTable> =>
  predictions(evaluation).flatMap(({ componentPath, prediction }) =>
    prediction.indexes
      .filter((index) => index.change === "dropped" && index.numDocs >= minDocuments)
      .map((index) => ({ componentPath, name: index.name, documents: index.numDocs })),
  );

/**
 * The indexes whose backfill the push waits for, on tables with `minDocuments`
 * documents or more: added by this push, or enabled before their staged
 * backfill finished. A staged index is backfilled in the background.
 */
export const blockingIndexes = (
  evaluation: Push.EvaluateSchemaResponse,
  minDocuments: number,
): ReadonlyArray<IndexOnLargeTable> =>
  predictions(evaluation).flatMap(({ componentPath, prediction }) =>
    prediction.indexes
      .filter(
        (index) =>
          index.needsBackfill &&
          index.staged !== true &&
          (index.change === "added" || index.change === "enabled") &&
          index.numDocs >= minDocuments,
      )
      .map((index) => ({ componentPath, name: index.name, documents: index.numDocs })),
  );

/** The tables whose staged validation the push throws away. */
export const discardedValidators = (
  evaluation: Push.EvaluateSchemaResponse,
): ReadonlyArray<DiscardedValidator> =>
  predictions(evaluation).flatMap(({ componentPath, prediction }) =>
    (prediction.discardedStagedValidators ?? []).map(({ tableName }) => ({
      componentPath,
      tableName,
    })),
  );

/** The indexes that the push drops, as `evaluatePush` lists them: with no table size. */
export const removedIndexes = (
  evaluation: Push.EvaluatePushResponse,
): ReadonlyArray<IndexOnLargeTable> =>
  Object.entries(evaluation.schemaChange.indexDiffs ?? {}).flatMap(([componentPath, diff]) =>
    (diff?.removedIndexes ?? []).map((index) => ({ componentPath, name: index.name })),
  );

const inComponent = (componentPath: string, name: string) =>
  componentPath === "" ? name : `${componentPath}:${name}`;

const listed = (indexes: ReadonlyArray<IndexOnLargeTable>) =>
  indexes
    .map((index) => {
      const name = inComponent(index.componentPath, index.name);
      return index.documents === undefined ? name : `${name} (${index.documents} documents)`;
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
  if (!options.skipLargeIndexesCheck) {
    const dropped = droppedIndexes(evaluation, LARGE_TABLE_DOCUMENTS);
    if (dropped.length > 0) {
      return yield* new LargeIndexDeletion({
        indexes: dropped,
        message: `This push drops indexes of tables with ${LARGE_TABLE_DOCUMENTS} documents or more on ${url}: ${listed(dropped)}. The documents stay, but a dropped index must be backfilled again to get it back. Set skipLargeIndexesCheck to allow it.`,
      });
    }
    const blocking = blockingIndexes(evaluation, LARGE_TABLE_DOCUMENTS);
    if (blocking.length > 0) {
      return yield* new LargeIndexBackfill({
        indexes: blocking,
        message: `This push adds indexes to tables with ${LARGE_TABLE_DOCUMENTS} documents or more on ${url}: ${listed(blocking)}. The deploy would wait until each backfill ends. Mark the index as staged to backfill it in the background, or set skipLargeIndexesCheck to allow it.`,
      });
    }
  }
  if (!options.allowUnstagingSchema) {
    const tables = discardedValidators(evaluation);
    if (tables.length > 0) {
      return yield* new StagedValidatorDeletion({
        tables,
        message: `This push discards the staged schema validation of ${tables.map((table) => inComponent(table.componentPath, table.tableName)).join(", ")} on ${url}. A validator that is staged again starts its validation from zero. Set allowUnstagingSchema to allow it.`,
      });
    }
  }
});

/**
 * The deletion check for a deployment that gave no schema evaluation. The CLI
 * sizes the tables with a system query then. Here no size is known, so a push
 * that drops any index fails.
 */
export const checkRemovedIndexes = Effect.fn(function* (
  evaluation: Push.EvaluatePushResponse,
  options: { readonly url: string },
) {
  const removed = removedIndexes(evaluation);
  if (removed.length > 0) {
    return yield* new LargeIndexDeletion({
      indexes: removed,
      message: `This push drops indexes on ${options.url}: ${listed(removed)}. The backend could not give the sizes of their tables, so the push stops as for a large table. The documents stay, but a dropped index must be backfilled again to get it back. Set skipLargeIndexesCheck: true to confirm the push.`,
    });
  }
});
