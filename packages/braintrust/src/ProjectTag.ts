import * as ProjectTags from "@distilled.cloud/braintrust/project_tags";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { catchNotFound, ignoreNotFound } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export type ProjectTagProps = ProjectTags.CreateProjectTagRequest;
export type ProjectTagAttrs = ProjectTags.ProjectTag;

export type ProjectTag = Resource<
  "Braintrust.ProjectTag",
  ProjectTagProps,
  ProjectTagAttrs,
  never,
  Providers
>;

/**
 * A Braintrust project tag — a colored label used to categorize spans,
 * experiments, and traces inside a project.
 *
 * Changing `project_id` replaces the project tag.
 *
 * @see https://www.braintrust.dev/docs/api-reference/project-tags/create-project-tag
 *
 * ### Creating a ProjectTag
 * ```typescript
 * const tag = yield* Braintrust.ProjectTag("HallucinationTag", {
 *   project_id: project.id,
 *   name: "hallucination",
 *   description: "Response contained unsupported claims",
 *   color: "#ef4444",
 * });
 * ```
 *
 * @resource
 * @product Project
 */
export const ProjectTag = Resource<ProjectTag>("Braintrust.ProjectTag");

export const ProjectTagProvider = () =>
  Provider.effect(
    ProjectTag,
    Effect.gen(function* () {
      const create = yield* ProjectTags.createProjectTag;
      const get = yield* ProjectTags.getProjectTagByProjectTagId;
      const update = yield* ProjectTags.updateProjectTag;
      const del = yield* ProjectTags.deleteProjectTag;

      return {
        stables: ["id", "project_id", "created"],
        diff: Effect.fn(function* ({ olds, news }) {
          if (!isResolved(news)) return undefined;
          if (olds.project_id !== news.project_id) {
            return { action: "replace" } as const;
          }
        }),
        list: () =>
          Stream.runCollect(ProjectTags.getProjectTag.items({})).pipe(
            Effect.map((chunk) => Array.from(chunk)),
          ),
        read: Effect.fn(function* ({ output }) {
          if (!output?.id) return undefined;
          return yield* get({ project_tag_id: output.id }).pipe(catchNotFound);
        }),
        reconcile: Effect.fn(function* ({ news, output }) {
          const observed = output?.id
            ? yield* get({ project_tag_id: output.id }).pipe(catchNotFound)
            : undefined;

          if (observed === undefined) {
            return yield* create(news);
          }

          return yield* update({
            project_tag_id: observed.id,
            name: news.name,
            description: news.description,
            color: news.color,
          });
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ project_tag_id: output.id }).pipe(ignoreNotFound);
        }),
      };
    }),
  );
