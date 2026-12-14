import * as datazone from "@distilled.cloud/aws/datazone";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { redactOptional, revealOptional } from "../internal/Sensitive.ts";

export interface GlossaryProps {
  /**
   * The identifier of the {@link Domain} the glossary is in. Accepts a
   * domain's `domainId` output. Changing it triggers a replacement.
   */
  domainId: string;
  /**
   * The identifier of the {@link Project} that owns the glossary. Accepts a
   * project's `projectId` output. Changing it triggers a replacement.
   */
  projectId: string;
  /**
   * Name of the glossary, unique in its project. Changing it renames the
   * glossary in place.
   * @default a generated physical name
   */
  name?: string;
  /** What the glossary covers, up to 4096 characters. */
  description?: string;
  /**
   * Whether the glossary's terms can be attached to assets. A disabled
   * glossary keeps its terms.
   * @default true
   */
  enabled?: boolean;
}

export interface Glossary extends Resource<
  "AWS.DataZone.Glossary",
  GlossaryProps,
  {
    /** The id DataZone gave the glossary. Terms are created under it. */
    glossaryId: string;
    /** The identifier of the domain the glossary is in. */
    domainId: string;
    /** The identifier of the project that owns the glossary. */
    projectId: string;
    /** The glossary's name. */
    name: string;
    /** `ENABLED` or `DISABLED`. */
    status: string;
  },
  never,
  undefined,
  GlossaryLookup
> {}

/**
 * Props for {@link Glossary.lookup}: find a glossary this stack doesn't
 * manage.
 */
export interface GlossaryLookup {
  /** The domain the glossary is in. */
  domainId: string;
  /** The project that owns the glossary. */
  projectId: string;
  /** The name of the existing glossary. */
  name: string;
}

/**
 * A business glossary in Amazon DataZone: a named set of terms that say what
 * the words used across a domain's data mean. Terms are found by the
 * domain's catalog search and can be attached to assets and their columns.
 *
 * A glossary carries no tags, so it is tracked by its id alone. One that
 * already exists under the same name in the project is updated in place.
 *
 * ### Creating Glossaries
 * **Example:** A glossary in a project
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const domain = yield* AWS.DataZone.Domain("Governance", {});
 * const project = yield* AWS.DataZone.Project("Bank", { domainId: domain.domainId });
 *
 * const glossary = yield* AWS.DataZone.Glossary("BankGlossary", {
 *   domainId: domain.domainId,
 *   projectId: project.projectId,
 *   description: "What the bank's words mean.",
 * });
 * ```
 *
 * ### Looking up an existing glossary
 * `Glossary.lookup` references a glossary Alchemy doesn't manage, found by
 * its name in a project. It is read during plan/deploy and never created,
 * updated or deleted.
 *
 * **Example:** Reference an existing glossary
 * ```typescript
 * const glossary = AWS.DataZone.Glossary.lookup({ domainId, projectId, name: "Finance" });
 * ```
 *
 * @resource
 */
export const Glossary = Resource<Glossary>("AWS.DataZone.Glossary");

export const GlossaryProvider = () =>
  Provider.effect(
    Glossary,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (id: string, props: { readonly name?: string }) {
        return props.name ?? (yield* createPhysicalName({ id, maxLength: 256 }));
      });

      // A glossary that is gone, or whose domain is, is reported as either:
      // DataZone checks the domain's authorization before existence.
      const getOrUndefined = Effect.fn(function* (domainId: string, glossaryId: string) {
        return yield* datazone
          .getGlossary({ domainIdentifier: domainId, identifier: glossaryId })
          .pipe(
            Effect.catchTags({
              ResourceNotFoundException: () => Effect.undefined,
              AccessDeniedException: () => Effect.undefined,
            }),
          );
      });

      // The search index follows a write by a few seconds: a name that was
      // just given may not be found yet, which the create's conflict covers.
      const findByName = Effect.fn(function* (domainId: string, projectId: string, name: string) {
        const found = yield* datazone
          .search({
            domainIdentifier: domainId,
            owningProjectIdentifier: projectId,
            searchScope: "GLOSSARY",
            searchText: name,
            maxResults: 50,
          })
          .pipe(Effect.catchTag("AccessDeniedException", () => Effect.undefined));
        return (found?.items ?? []).find(
          (item) => (revealOptional(item.glossaryItem?.name) ?? "") === name,
        )?.glossaryItem?.id;
      });

      const toAttributes = (glossary: datazone.GetGlossaryOutput) => ({
        glossaryId: glossary.id,
        domainId: glossary.domainId,
        projectId: glossary.owningProjectId,
        name: Redacted.value(glossary.name),
        status: glossary.status,
      });

      return Glossary.Provider.of({
        stables: ["glossaryId", "domainId", "projectId"],

        // Glossaries are keyed by their domain: there is nothing to list without one.
        list: () => Effect.succeed([]),

        lookup: Effect.fn(function* (props) {
          const glossaryId = yield* findByName(props.domainId, props.projectId, props.name);
          if (glossaryId === undefined) return undefined;
          const glossary = yield* getOrUndefined(props.domainId, glossaryId);
          return glossary === undefined ? undefined : toAttributes(glossary);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const domainId = output?.domainId ?? olds?.domainId;
          const projectId = output?.projectId ?? olds?.projectId;
          if (domainId === undefined || projectId === undefined) return undefined;
          const glossaryId =
            output?.glossaryId ??
            (yield* findByName(domainId, projectId, yield* createName(id, olds ?? {})));
          if (glossaryId === undefined) return undefined;
          const glossary = yield* getOrUndefined(domainId, glossaryId);
          return glossary === undefined ? undefined : toAttributes(glossary);
        }),

        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return undefined;
          if (
            olds !== undefined &&
            (olds.domainId !== news.domainId || olds.projectId !== news.projectId)
          ) {
            return { action: "replace" } as const;
          }
        }),

        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const { domainId, projectId } = news;
          const name = yield* createName(id, news);
          const status = news.enabled === false ? "DISABLED" : "ENABLED";

          // Observe: the id in state, or after its loss the name.
          let glossary = output?.glossaryId
            ? yield* getOrUndefined(domainId, output.glossaryId)
            : undefined;
          const find = Effect.gen(function* () {
            const foundId = yield* findByName(domainId, projectId, name);
            return foundId === undefined ? undefined : yield* getOrUndefined(domainId, foundId);
          });
          glossary ??= yield* find;

          // Ensure. A project made a moment ago may not let its owner in yet.
          if (glossary === undefined) {
            const created = yield* datazone
              .createGlossary({
                domainIdentifier: domainId,
                owningProjectIdentifier: projectId,
                name: Redacted.make(name),
                description: redactOptional(news.description),
                status,
              })
              .pipe(
                Effect.retry({
                  while: (e) => e._tag === "AccessDeniedException",
                  schedule: Schedule.max([Schedule.fixed("3 seconds"), Schedule.recurs(10)]),
                }),
                // The name is taken by a glossary the search has not caught up to.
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
            glossary =
              created === undefined ? undefined : yield* getOrUndefined(domainId, created.id);
          }
          if (glossary === undefined) {
            return yield* Effect.die(`The glossary ${name} could not be found after it was made.`);
          }

          // Sync: what DataZone holds against what is asked for.
          const observed = {
            name: Redacted.value(glossary.name),
            description:
              glossary.description === undefined ? undefined : Redacted.value(glossary.description),
            status: glossary.status,
          };
          if (
            observed.name !== name ||
            (news.description !== undefined && observed.description !== news.description) ||
            observed.status !== status
          ) {
            yield* datazone.updateGlossary({
              domainIdentifier: domainId,
              identifier: glossary.id,
              name: Redacted.make(name),
              description: redactOptional(news.description),
              status,
            });
            glossary = (yield* getOrUndefined(domainId, glossary.id)) ?? glossary;
          }

          yield* session.note(glossary.id);
          return toAttributes(glossary);
        }),

        delete: Effect.fn(function* ({ output }) {
          const gone = {
            ResourceNotFoundException: () => Effect.void,
            // A glossary whose domain is gone is refused before it is looked for.
            AccessDeniedException: () => Effect.void,
          };
          // DataZone deletes only a disabled glossary.
          yield* datazone
            .updateGlossary({
              domainIdentifier: output.domainId,
              identifier: output.glossaryId,
              status: "DISABLED",
            })
            .pipe(Effect.catchTags(gone));
          yield* datazone
            .deleteGlossary({ domainIdentifier: output.domainId, identifier: output.glossaryId })
            .pipe(
              // Its terms are deleted first, and the glossary sees that a moment later.
              Effect.retry({
                while: (e) => e._tag === "ConflictException",
                schedule: Schedule.max([Schedule.fixed("3 seconds"), Schedule.recurs(10)]),
              }),
              Effect.catchTags(gone),
            );
        }),
      });
    }),
  );
