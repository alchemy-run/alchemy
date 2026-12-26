import * as workspaces from "@distilled.cloud/aws/workspaces";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createTagsList } from "alchemy/Tags";
import { sameValue } from "alchemy/Util/equal";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";
import {
  desiredTagsOf,
  inRegion,
  isOwned,
  regionOf,
  resolveNameConflict,
  retryWhileInUse,
  syncTags,
} from "./internal.ts";

export interface AgenticContextProps {
  /**
   * Name of the context, unique among the agentic contexts in the account.
   * At most 64 characters. If omitted, a unique name is generated. Changing
   * the name replaces the context.
   */
  name?: string;

  /**
   * A description of the context, up to 255 characters. Changing it
   * replaces the context.
   */
  description?: string;

  /**
   * How the agent uses the context: `STEERING` for instructions it follows in
   * every session (an "Agent.md" in the console),
   * `SKILL` for a skill the agent can load, or `WORKFLOW` for a workflow it
   * can run. Changing it replaces the context.
   */
  contextType: "STEERING" | "SKILL" | "WORKFLOW";

  /**
   * Name of the file the service writes the context to on the WorkSpace,
   * such as `conventions.md`. It ends in `.md` and holds letters, digits,
   * `.`, `_` and `-` only: it is a file name, not a path. Changing it
   * replaces the context.
   */
  targetFilePath: string;

  /**
   * The Markdown content of the context, up to 1 MiB. A skill starts with
   * `name` and `description` front matter, which the agent reads to decide
   * when the skill applies. Changing it replaces the context.
   */
  body?: Redacted.Redacted<string>;

  /**
   * AWS region to create the context in. Defaults to the stack's region. Agentic
   * WorkSpaces is not available in every region. Changing the region
   * replaces the context.
   */
  region?: string;

  /**
   * Tags to apply to the context. Merged with internal Alchemy tags.
   */
  tags?: Record<string, string>;
}

export interface AgenticContext extends Resource<
  "AWS.WorkSpaces.AgenticContext",
  AgenticContextProps,
  {
    /** The ID of the agentic context. */
    agenticContextId: string;
    /** The name of the agentic context. */
    name: string;
    /** How the agent uses the context. */
    contextType: workspaces.AgenticContextType;
    /** Name of the file the service writes the context to on the WorkSpace. */
    targetFilePath: string;
    /** The region the context lives in. */
    region: string;
  },
  never,
  Providers
> {}

/**
 * An Amazon WorkSpaces agentic context: Markdown content that the service
 * writes to a file on a WorkSpace for the agent running there to use.
 *
 * A context is steering (standing instructions), a skill, or a workflow.
 * Attach it to WorkSpaces through an `AgenticPersonaConfiguration`. The API
 * has no update operation, so a change to anything but `tags` replaces the
 * context.
 *
 * ### Creating a Context
 * **Example:** Steering instructions
 * ```typescript
 * import * as WorkSpaces from "@alchemy.run/aws/WorkSpaces";
 *
 * const steering = yield* WorkSpaces.AgenticContext("Conventions", {
 *   contextType: "STEERING",
 *   targetFilePath: "conventions.md",
 *   body: Redacted.make("# Conventions\n\nRun the tests before you commit."),
 * });
 * ```
 *
 * **Example:** A skill with a description
 * ```typescript
 * const skill = yield* WorkSpaces.AgenticContext("ReleaseSkill", {
 *   contextType: "SKILL",
 *   description: "How to cut a release",
 *   targetFilePath: "release-skill.md",
 *   body: Redacted.make(
 *     [
 *       "---",
 *       "name: release",
 *       "description: Cut a release. Use when the user asks to ship a version.",
 *       "---",
 *       "# Release",
 *       "1. Bump the version.",
 *       "2. Tag the commit.",
 *     ].join("\n"),
 *   ),
 * });
 * ```
 *
 * ### Using a Context in a Persona
 * **Example:** Give a persona the context
 * ```typescript
 * const persona = yield* WorkSpaces.AgenticPersonaConfiguration("Engineer", {
 *   modelIds: ["anthropic.claude-sonnet-5-5"],
 *   agenticContextIds: [steering.agenticContextId],
 * });
 * ```
 *
 * @resource
 */
export const AgenticContext = Resource<AgenticContext>("AWS.WorkSpaces.AgenticContext");

const toAttributes = (
  live: workspaces.AgenticContext,
  region: string,
): AgenticContext["Attributes"] => ({
  agenticContextId: live.Id,
  name: live.Name,
  contextType: live.ContextType,
  targetFilePath: live.TargetFilePath,
  region,
});

/** Read a context; the typed not-found becomes `undefined`. */
const readContext = (agenticContextId: string) =>
  workspaces.getAgenticContext({ AgenticContextId: agenticContextId }).pipe(
    Effect.map((r) => r.AgenticContext),
    Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
  );

/** Find a context by its account-unique name. */
const findContextByName = (name: string) =>
  workspaces.listAgenticContexts.items({}).pipe(
    Stream.filter((summary) => summary.Name === name),
    Stream.runHead,
    Effect.map((found) => (found._tag === "Some" ? found.value.Id : undefined)),
  );

export const AgenticContextProvider = () =>
  Provider.effect(
    AgenticContext,
    Effect.gen(function* () {
      const nameOf = Effect.fn(function* (id: string, props: { name?: string | undefined }) {
        return props.name ?? (yield* createPhysicalName({ id, maxLength: 64 }));
      });

      return AgenticContext.Provider.of({
        stables: ["agenticContextId", "name", "contextType", "targetFilePath", "region"],

        list: Effect.fn(function* () {
          const region = yield* regionOf(undefined);
          return yield* workspaces.listAgenticContexts.items({}).pipe(
            Stream.mapEffect((summary) => readContext(summary.Id), { concurrency: 5 }),
            Stream.filter((live) => live !== undefined),
            Stream.map((live) => toAttributes(live, region)),
            Stream.runCollect,
            Effect.map((chunk) => Array.from(chunk)),
          );
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const region = yield* regionOf(output?.region ?? olds?.region);
          return yield* inRegion(region)(
            Effect.gen(function* () {
              const agenticContextId =
                output?.agenticContextId ??
                (yield* findContextByName(yield* nameOf(id, olds ?? {})));
              if (agenticContextId === undefined) return undefined;
              const live = yield* readContext(agenticContextId);
              if (live === undefined) return undefined;
              const attrs = toAttributes(live, region);
              return (yield* isOwned(id, live.Id)) ? attrs : Unowned(attrs);
            }),
          );
        }),

        // Contexts are immutable: everything but tags replaces. A context
        // with an explicit name is deleted first, since names are unique.
        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return undefined;
          if ((yield* regionOf(news.region)) !== (yield* regionOf(olds.region))) {
            return { action: "replace" } as const;
          }
          if (
            news.name !== olds.name ||
            news.description !== olds.description ||
            news.contextType !== olds.contextType ||
            news.targetFilePath !== olds.targetFilePath ||
            !sameValue(news.body, olds.body)
          ) {
            return news.name !== undefined && news.name === olds.name
              ? ({ action: "replace", deleteFirst: true } as const)
              : ({ action: "replace" } as const);
          }
        }),

        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const name = output?.name ?? (yield* nameOf(id, news));
          const desiredTags = yield* desiredTagsOf(id, news.tags);
          const region = yield* regionOf(output?.region ?? news.region);

          return yield* inRegion(region)(
            Effect.gen(function* () {
              // OBSERVE — the cached ID may point at a context deleted out of band.
              let live = output?.agenticContextId
                ? yield* readContext(output.agenticContextId)
                : undefined;

              // ENSURE — a name conflict is a context we already created (a
              // lost state write or a concurrent create) or someone else's.
              if (live === undefined) {
                const agenticContextId = yield* workspaces
                  .createAgenticContext({
                    Name: name,
                    Description: news.description,
                    ContextType: news.contextType,
                    TargetFilePath: news.targetFilePath,
                    ContextBody: news.body,
                    Tags: createTagsList(desiredTags),
                  })
                  .pipe(
                    Effect.map((r) => r.AgenticContextId),
                    Effect.catchTag("ConflictException", (conflict) =>
                      resolveNameConflict(id, "Agentic context", name, conflict),
                    ),
                  );
                yield* session.note(`Created agentic context ${agenticContextId}`);
                live = (yield* workspaces.getAgenticContext({
                  AgenticContextId: agenticContextId,
                })).AgenticContext;
              }

              // SYNC tags against the observed tags.
              yield* syncTags(live.Id, desiredTags);

              return toAttributes(live, region);
            }),
          );
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* retryWhileInUse(
            workspaces.deleteAgenticContext({ AgenticContextId: output.agenticContextId }),
          ).pipe(
            Effect.catchTag("ResourceNotFoundException", () => Effect.void),
            inRegion(output.region),
          );
        }),
      });
    }),
  );
