import * as glue from "@distilled.cloud/aws/glue";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";

export interface GlossaryTermAssociationProps {
  /**
   * The identifier of the asset the terms describe: an `Asset`'s `assetId`,
   * or the ARN of a table (`table.tableArn`). Changing it replaces the
   * association.
   *
   * A table has an asset only once catalog discovery is turned on for the
   * account; until Glue has created it, the deploy fails with
   * `GlossaryTermTargetNotFound`.
   */
  asset: string;
  /**
   * The name of one column of the table to attach the terms to, instead of
   * the table as a whole. Changing it replaces the association.
   */
  column?: string;
  /**
   * The ids of the glossary terms to attach (`term.termId`), up to 10. Terms
   * attached to the asset by anything else are left alone.
   */
  terms: string[];
}

export interface GlossaryTermAssociation extends Resource<
  "AWS.Glue.GlossaryTermAssociation",
  GlossaryTermAssociationProps,
  {
    /** The identifier of the asset the terms are attached to. */
    assetId: string;
    /** The column the terms are attached to, when it is not the whole asset. */
    column: string | undefined;
    /** The ids of the terms this association attached. */
    terms: string[];
  },
  {},
  Providers
> {}

/**
 * Glossary terms attached to an asset in the AWS Glue Data Catalog, or to
 * one column of a table. Attaching a term says what the data means in the
 * business's own words: the asset then lists the term, and the catalog's
 * search can filter on it.
 *
 * The association owns only the terms it lists. Removing it detaches those
 * and leaves any other term on the asset in place.
 * ### Attaching Terms
 * **Example:** Terms on an asset
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const glossary = yield* AWS.Glue.Glossary("Bank");
 * const overdrawn = yield* AWS.Glue.GlossaryTerm("Overdrawn", {
 *   glossary: glossary.glossaryId,
 *   shortDescription: "An account whose balance is below zero.",
 * });
 *
 * yield* AWS.Glue.GlossaryTermAssociation("LedgerGuideTerms", {
 *   asset: guide.assetId,
 *   terms: [overdrawn.termId],
 * });
 * ```
 *
 * ### Tables and columns
 * Glue creates a table's asset, under the table's ARN, once catalog
 * discovery is turned on for the account.
 *
 * **Example:** Terms on a table
 * ```typescript
 * yield* AWS.Glue.GlossaryTermAssociation("AccountsTerms", {
 *   asset: accounts.tableArn,
 *   terms: [account.termId],
 * });
 * ```
 *
 * **Example:** Terms on one column
 * ```typescript
 * yield* AWS.Glue.GlossaryTermAssociation("BalanceTerms", {
 *   asset: accounts.tableArn,
 *   column: "balance",
 *   terms: [overdrawn.termId],
 * });
 * ```
 *
 * @resource
 */
export const GlossaryTermAssociation = Resource<GlossaryTermAssociation>(
  "AWS.Glue.GlossaryTermAssociation",
);

/**
 * The asset, or the column of it, that terms were to be attached to does not
 * exist. A table has an asset only once catalog discovery is turned on for
 * the account and Glue has picked the table up.
 */
export class GlossaryTermTargetNotFound extends Data.TaggedError(
  "AWS.Glue.GlossaryTermTargetNotFound",
)<{
  readonly message: string;
  readonly asset: string;
  readonly column: string | undefined;
}> {}

/**
 * Glue answers a change to an asset's terms with an internal error while
 * another of the asset's terms is being deleted, and succeeds a moment later.
 */
const retryWhileTermsChange = <A, E extends { _tag: string }, R>(
  self: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.retry(self, {
    while: (e) =>
      e._tag === "ConcurrentModificationException" || e._tag === "InternalServiceException",
    schedule: Schedule.max([Schedule.fixed("2 seconds"), Schedule.recurs(8)]),
  });

/** The iterable form that holds a table asset's columns. */
const COLUMNS = "columns";

export const GlossaryTermAssociationProvider = () =>
  Provider.effect(
    GlossaryTermAssociation,
    Effect.gen(function* () {
      /**
       * What the terms attach to, as observed: the asset itself, or the item
       * of its `columns` form that holds the column. `undefined` when the
       * asset or the column is gone.
       */
      const observe = (assetId: string, column: string | undefined) =>
        (column === undefined
          ? glue.getAsset({ Identifier: assetId }).pipe(
              Effect.map((asset) => ({
                target: { AssetIdentifier: assetId },
                terms: asset.GlossaryTerms ?? [],
              })),
            )
          : glue.listIterableForms
              .pages({ AssetIdentifier: assetId, IterableFormName: COLUMNS })
              .pipe(
                Stream.flatMap((page) => Stream.fromIterable(page.Items ?? [])),
                Stream.filter((item) => item.ItemName === column && item.ItemId !== undefined),
                Stream.runHead,
                Effect.map((found) =>
                  found._tag === "Some"
                    ? {
                        target: {
                          AssetIdentifier: assetId,
                          IterableFormName: COLUMNS,
                          ItemIdentifier: found.value.ItemId!,
                        },
                        terms: found.value.GlossaryTerms ?? [],
                      }
                    : undefined,
                ),
              )
        ).pipe(Effect.catchTag("EntityNotFoundException", () => Effect.undefined));

      const detach = Effect.fn(function* (
        assetId: string,
        column: string | undefined,
        terms: readonly string[],
      ) {
        if (terms.length === 0) return;
        const observed = yield* observe(assetId, column);
        // The asset or the column is gone, and its terms with it.
        if (observed === undefined) return;
        const attached = terms.filter((term) => observed.terms.includes(term));
        if (attached.length === 0) return;
        yield* glue
          .disassociateGlossaryTerms({ ...observed.target, GlossaryTermIdentifiers: attached })
          .pipe(
            retryWhileTermsChange,
            Effect.catchTag("EntityNotFoundException", () => Effect.void),
          );
      });

      return GlossaryTermAssociation.Provider.of({
        stables: ["assetId", "column"],

        // An association is keyed by its asset, and Glue cannot list those.
        list: () => Effect.succeed([]),

        read: Effect.fn(function* ({ output }) {
          if (output === undefined) return undefined;
          const observed = yield* observe(output.assetId, output.column);
          if (observed === undefined) return undefined;
          return {
            ...output,
            terms: output.terms.filter((term) => observed.terms.includes(term)),
          };
        }),

        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return undefined;
          if (olds.asset !== news.asset || olds.column !== news.column) {
            return { action: "replace" } as const;
          }
          // terms are attached and detached in place
        }),

        reconcile: Effect.fn(function* ({ news, output, session }) {
          const desired = [...new Set(news.terms)];

          // 1. OBSERVE
          const observed = yield* observe(news.asset, news.column);
          if (observed === undefined) {
            return yield* new GlossaryTermTargetNotFound({
              message:
                news.column === undefined
                  ? `Glue has no asset ${news.asset}.`
                  : `Glue has no asset ${news.asset} with a column ${news.column}.`,
              asset: news.asset,
              column: news.column,
            });
          }

          // 2. SYNC — attach what is missing, then detach what this
          // association attached before and no longer lists.
          const missing = desired.filter((term) => !observed.terms.includes(term));
          if (missing.length > 0) {
            yield* glue
              .associateGlossaryTerms({ ...observed.target, GlossaryTermIdentifiers: missing })
              .pipe(retryWhileTermsChange);
          }
          const stale = (output?.terms ?? []).filter(
            (term) => !desired.includes(term) && observed.terms.includes(term),
          );
          if (stale.length > 0) {
            yield* glue
              .disassociateGlossaryTerms({ ...observed.target, GlossaryTermIdentifiers: stale })
              .pipe(retryWhileTermsChange);
          }

          yield* session.note(
            news.column === undefined ? news.asset : `${news.asset}#${news.column}`,
          );
          return { assetId: news.asset, column: news.column, terms: desired };
        }),

        delete: Effect.fn(function* ({ output }) {
          // Detaching a term that is not attached succeeds.
          yield* detach(output.assetId, output.column, output.terms);
        }),
      });
    }),
  );
