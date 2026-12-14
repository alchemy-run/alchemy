import * as datazone from "@distilled.cloud/aws/datazone";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";

export interface GlossaryTermProps {
  /**
   * The identifier of the {@link Domain} the term is in. Accepts a domain's
   * `domainId` output. Changing it triggers a replacement.
   */
  domainId: string;
  /**
   * The identifier of the {@link Glossary} the term belongs to. Accepts a
   * glossary's `glossaryId` output. Changing it triggers a replacement.
   */
  glossaryId: string;
  /**
   * The term, unique in its glossary. Changing it renames the term in place.
   * @default the resource's logical id
   */
  name?: Redacted.Redacted<string>;
  /** A one-line definition, up to 1024 characters. */
  shortDescription?: Redacted.Redacted<string>;
  /** The full definition, up to 4096 characters. Markdown is rendered. */
  longDescription?: Redacted.Redacted<string>;
  /** The ids of the terms this one is a kind of. */
  isA?: string[];
  /** The ids of the terms this one classifies. */
  classifies?: string[];
  /**
   * Whether the term can be attached to assets.
   * @default true
   */
  enabled?: boolean;
}

export interface GlossaryTerm extends Resource<
  "AWS.DataZone.GlossaryTerm",
  GlossaryTermProps,
  {
    /** The id DataZone gave the term. Assets and projects name it by this. */
    termId: string;
    /** The identifier of the domain the term is in. */
    domainId: string;
    /** The identifier of the glossary the term belongs to. */
    glossaryId: string;
    /** The term. */
    name: Redacted.Redacted<string>;
    /** `ENABLED` or `DISABLED`. */
    status: string;
  }
> {}

/**
 * A term of an Amazon DataZone business glossary: a word, and what it means.
 *
 * ### Creating Terms
 * **Example:** A term and its definition
 * ```typescript
 * const overdrawn = yield* AWS.DataZone.GlossaryTerm("Overdrawn", {
 *   domainId: domain.domainId,
 *   glossaryId: glossary.glossaryId,
 *   shortDescription: Redacted.make("An account whose balance is below zero."),
 *   longDescription: Redacted.make("Account and (Balance some integer[< 0])"),
 * });
 * ```
 *
 * **Example:** A term that is a kind of another
 * ```typescript
 * const savings = yield* AWS.DataZone.GlossaryTerm("SavingsAccount", {
 *   domainId: domain.domainId,
 *   glossaryId: glossary.glossaryId,
 *   isA: [account.termId],
 * });
 * ```
 *
 * @resource
 */
export const GlossaryTerm = Resource<GlossaryTerm>("AWS.DataZone.GlossaryTerm");

const same = (a: ReadonlyArray<string> | undefined, b: ReadonlyArray<string> | undefined) => {
  const left = [...(a ?? [])].sort((x, y) => x.localeCompare(y));
  const right = [...(b ?? [])].sort((x, y) => x.localeCompare(y));
  return left.length === right.length && left.every((item, i) => item === right[i]);
};

export const GlossaryTermProvider = () =>
  Provider.effect(
    GlossaryTerm,
    Effect.gen(function* () {
      // A term that is gone, or whose domain is, is reported as either:
      // DataZone checks the domain's authorization before existence.
      const getOrUndefined = Effect.fn(function* (domainId: string, termId: string) {
        return yield* datazone
          .getGlossaryTerm({ domainIdentifier: domainId, identifier: termId })
          .pipe(
            Effect.catchTags({
              ResourceNotFoundException: () => Effect.undefined,
              AccessDeniedException: () => Effect.undefined,
            }),
          );
      });

      // The search index follows a write by a few seconds.
      const findByName = Effect.fn(function* (
        domainId: string,
        glossaryId: string,
        name: Redacted.Redacted<string>,
      ) {
        const found = yield* datazone
          .search({
            domainIdentifier: domainId,
            searchScope: "GLOSSARY_TERM",
            // The search API takes its text as a plain string.
            searchText: Redacted.value(name),
            maxResults: 50,
          })
          .pipe(Effect.catchTag("AccessDeniedException", () => Effect.undefined));
        return (found?.items ?? []).find(
          (item) =>
            item.glossaryTermItem?.glossaryId === glossaryId &&
            Equal.equals(item.glossaryTermItem.name, name),
        )?.glossaryTermItem?.id;
      });

      const toAttributes = (term: datazone.GetGlossaryTermOutput) => ({
        termId: term.id,
        domainId: term.domainId,
        glossaryId: term.glossaryId,
        name: term.name,
        status: term.status,
      });

      return GlossaryTerm.Provider.of({
        stables: ["termId", "domainId", "glossaryId"],

        // Terms are keyed by their domain: there is nothing to list without one.
        list: () => Effect.succeed([]),

        read: Effect.fn(function* ({ id, olds, output }) {
          const domainId = output?.domainId ?? olds?.domainId;
          const glossaryId = output?.glossaryId ?? olds?.glossaryId;
          if (domainId === undefined || glossaryId === undefined) return undefined;
          const termId =
            output?.termId ??
            (yield* findByName(domainId, glossaryId, olds?.name ?? Redacted.make(id)));
          if (termId === undefined) return undefined;
          const term = yield* getOrUndefined(domainId, termId);
          return term === undefined ? undefined : toAttributes(term);
        }),

        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return undefined;
          if (
            olds !== undefined &&
            (olds.domainId !== news.domainId || olds.glossaryId !== news.glossaryId)
          ) {
            return { action: "replace" } as const;
          }
        }),

        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const { domainId, glossaryId } = news;
          const name = news.name ?? Redacted.make(id);
          const status = news.enabled === false ? "DISABLED" : "ENABLED";
          // DataZone takes no empty list: a relation with no terms is left out.
          const termRelations = {
            ...(news.isA?.length ? { isA: news.isA } : {}),
            ...(news.classifies?.length ? { classifies: news.classifies } : {}),
          };

          // Observe: the id in state, or after its loss the name.
          let term = output?.termId ? yield* getOrUndefined(domainId, output.termId) : undefined;
          const find = Effect.gen(function* () {
            const foundId = yield* findByName(domainId, glossaryId, name);
            return foundId === undefined ? undefined : yield* getOrUndefined(domainId, foundId);
          });
          term ??= yield* find;

          // Ensure.
          if (term === undefined) {
            const created = yield* datazone
              .createGlossaryTerm({
                domainIdentifier: domainId,
                glossaryIdentifier: glossaryId,
                name,
                shortDescription: news.shortDescription,
                longDescription: news.longDescription,
                termRelations: Object.keys(termRelations).length > 0 ? termRelations : undefined,
                status,
              })
              .pipe(
                // The name is taken by a term the search has not caught up to.
                Effect.catchTag("ConflictException", () =>
                  find.pipe(
                    Effect.repeat({
                      schedule: Schedule.fixed("3 seconds"),
                      until: (found) => found !== undefined,
                      times: 10,
                    }),
                  ),
                ),
              );
            term = created === undefined ? undefined : yield* getOrUndefined(domainId, created.id);
          }
          if (term === undefined) {
            return yield* Effect.die(`The term ${id} could not be found after it was made.`);
          }

          // Sync: what DataZone holds against what is asked for.
          if (
            !Equal.equals(term.name, name) ||
            !Equal.equals(term.shortDescription, news.shortDescription) ||
            !Equal.equals(term.longDescription, news.longDescription) ||
            !same(term.termRelations?.isA, news.isA) ||
            !same(term.termRelations?.classifies, news.classifies) ||
            term.status !== status
          ) {
            yield* datazone.updateGlossaryTerm({
              domainIdentifier: domainId,
              glossaryIdentifier: glossaryId,
              identifier: term.id,
              name,
              // An empty text takes a description away.
              shortDescription: news.shortDescription ?? Redacted.make(""),
              longDescription: news.longDescription ?? Redacted.make(""),
              termRelations,
              status,
            });
            term = (yield* getOrUndefined(domainId, term.id)) ?? term;
          }

          yield* session.note(term.id);
          return toAttributes(term);
        }),

        delete: Effect.fn(function* ({ output }) {
          const gone = {
            ResourceNotFoundException: () => Effect.void,
            // A term whose domain is gone is refused before it is looked for.
            AccessDeniedException: () => Effect.void,
          };
          // DataZone deletes only a disabled term.
          yield* datazone
            .updateGlossaryTerm({
              domainIdentifier: output.domainId,
              glossaryIdentifier: output.glossaryId,
              identifier: output.termId,
              status: "DISABLED",
            })
            .pipe(Effect.catchTags(gone));
          yield* datazone
            .deleteGlossaryTerm({ domainIdentifier: output.domainId, identifier: output.termId })
            .pipe(Effect.catchTags(gone));
        }),
      });
    }),
  );
