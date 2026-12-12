import * as ProjectGroups from "@distilled.cloud/braintrust/project_groups";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { catchNotFound, ignoreNotFound } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export interface ProjectGroupProps {
  /** Name of the project group. */
  readonly name: string;
  /** Textual description of the project group. */
  readonly description?: string | null;
  /** Organization name (required if the API key belongs to multiple organizations). */
  readonly org_name?: string | null;
  /** Project IDs that belong to this project group. */
  readonly member_projects?: readonly string[];
}

export type ProjectGroupAttrs = ProjectGroups.ProjectGroup;

export type ProjectGroup = Resource<
  "Braintrust.ProjectGroup",
  ProjectGroupProps,
  ProjectGroupAttrs,
  never,
  Providers
>;

/**
 * A Braintrust project group — organizes related projects under a shared folder
 * or team grouping inside an organization.
 *
 * Changing `org_name` replaces the project group.
 *
 * @see https://www.braintrust.dev/docs/api-reference/project-groups/create-project-group
 *
 * ### Creating a ProjectGroup
 * ```typescript
 * const group = yield* Braintrust.ProjectGroup("CoreAI", {
 *   name: "Core AI",
 *   description: "Production AI applications",
 *   member_projects: [project.id],
 * });
 * ```
 *
 * @resource
 * @product Project
 */
export const ProjectGroup = Resource<ProjectGroup>("Braintrust.ProjectGroup");

export const ProjectGroupProvider = () =>
  Provider.effect(
    ProjectGroup,
    Effect.gen(function* () {
      const create = yield* ProjectGroups.createProjectGroup;
      const get = yield* ProjectGroups.getProjectGroupByProjectGroupId;
      const update = yield* ProjectGroups.updateProjectGroup;
      const del = yield* ProjectGroups.deleteProjectGroup;

      return {
        stables: ["id", "org_id", "created"],
        diff: Effect.fn(function* ({ olds, news }) {
          if (!isResolved(news)) return undefined;
          if (olds.org_name !== news.org_name) {
            return { action: "replace" } as const;
          }
        }),
        list: () =>
          Stream.runCollect(ProjectGroups.getProjectGroup.items({})).pipe(
            Effect.map((chunk) => Array.from(chunk)),
          ),
        read: Effect.fn(function* ({ olds, output, previous }) {
          if (output?.id) {
            return yield* get({ project_group_id: output.id }).pipe(catchNotFound);
          }
          if (olds?.name) {
            const existing = yield* ProjectGroups.getProjectGroup({
              project_group_name: olds.name,
              org_name: olds.org_name ?? undefined,
              limit: 10,
            }).pipe(
              Effect.map((res) => res.objects.find((g) => g.name === olds.name)),
              catchNotFound,
            );
            if (existing) {
              return existing.id === previous?.id ? existing : Unowned(existing);
            }
          }
          return undefined;
        }),
        reconcile: Effect.fn(function* ({ news, output }) {
          const observed = output?.id
            ? yield* get({ project_group_id: output.id }).pipe(catchNotFound)
            : undefined;

          let current = observed;
          if (current === undefined) {
            current = yield* create({
              name: news.name,
              description: news.description,
              org_name: news.org_name,
            });
          }

          const desired = new Set(news.member_projects ?? []);
          const existing = new Set(current.member_projects ?? []);
          const add = [...desired].filter((id) => !existing.has(id));
          const remove = [...existing].filter((id) => !desired.has(id));

          if (observed !== undefined || add.length > 0 || remove.length > 0) {
            current = yield* update({
              project_group_id: current.id,
              name: news.name,
              description: news.description,
              add_member_projects: add.length > 0 ? add : undefined,
              remove_member_projects: remove.length > 0 ? remove : undefined,
            });
          }

          return current;
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ project_group_id: output.id }).pipe(ignoreNotFound);
        }),
      };
    }),
  );
