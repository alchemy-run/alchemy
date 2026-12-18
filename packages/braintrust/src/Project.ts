import * as Organizations from "@distilled.cloud/braintrust/organizations";
import * as ProjectGroups from "@distilled.cloud/braintrust/project_groups";
import * as Projects from "@distilled.cloud/braintrust/projects";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Output from "alchemy/Output";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { catchNotFound, ignoreNotFound } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export class ProjectGroupNotFound extends Data.TaggedError("ProjectGroupNotFound")<{
  readonly message: string;
}> {}

export interface ProjectProps {
  /** Name of the project. */
  readonly name: string;
  /** Textual description of the project. */
  readonly description?: string | null;
  /** Organization name (required if the API key belongs to multiple organizations). */
  readonly org_name?: string | null;
  /** Name of the project group to assign the project to on creation. */
  readonly project_group_name?: string | null;
  /** Project settings (retention, comparison key, span field priority, etc.). */
  readonly settings?: Projects.UpdateProjectRequestSettings | null;
}

export type ProjectAttrs = Projects.Project;

export interface ProjectLookup {
  /** Project ID to look up. */
  readonly id?: string;
  /** Project name to look up. */
  readonly name?: string;
  /** Optional organization name filter. */
  readonly org_name?: string;
}

export type Project = Resource<
  "Braintrust.Project",
  ProjectProps,
  ProjectAttrs,
  never,
  Providers,
  ProjectLookup
>;

/**
 * A Braintrust project — the top-level container for experiments, datasets,
 * prompts, functions, logs, scores, tags, automations, and views.
 *
 * @see https://www.braintrust.dev/docs/api-reference/projects/create-project
 *
 * ### Creating a Project
 * ```typescript
 * const project = yield* Braintrust.Project("AppProject", {
 *   name: "my-ai-app",
 *   description: "Production LLM observability and evals",
 * });
 * ```
 *
 * ### Using a project this stack doesn't manage
 * `Project.external(id)` refers to an existing project by its ID. Unlike
 * `Project.lookup`, it makes no API call, so the deploy credential needs no
 * read access to the project. Pass it wherever a binding takes a project.
 *
 * **Example:** Write traces to an existing project
 * ```typescript
 * const project = Braintrust.Project.external("6bd5ee3d-…");
 * const traces = yield* Braintrust.Traces.Write(project);
 * ```
 *
 * @resource
 * @product Project
 */
export const Project = Object.assign(Resource<Project>("Braintrust.Project"), {
  /**
   * Refer to an existing project by its ID, without looking it up. The
   * project is neither created, read, nor deleted by this stack.
   */
  external: (id: string | Output.Output<string, never>): ProjectReference => ({
    id: Output.asOutput(id) as ProjectReference["id"],
  }),
});

/** What a binding needs of a project: its ID. A {@link Project} or `Project.external(id)`. */
export type ProjectReference = Pick<Project, "id">;

export const ProjectProvider = () =>
  Provider.effect(
    Project,
    Effect.gen(function* () {
      const create = yield* Projects.createProject;
      const get = yield* Projects.getProjectByProjectId;
      const getOrg = yield* Organizations.getOrganizationByOrganizationId;
      const listGroups = yield* ProjectGroups.getProjectGroup;
      const updateGroup = yield* ProjectGroups.updateProjectGroup;
      const update = yield* Projects.updateProject;
      const del = yield* Projects.deleteProject;

      return {
        stables: ["id", "org_id", "created"],
        diff: Effect.fn(function* ({ olds, news, output }) {
          if (!isResolved(news)) return undefined;
          let orgChanged = olds.org_name !== news.org_name;
          if (orgChanged && output?.org_id) {
            if (!news.org_name) {
              orgChanged = false;
            } else if (!olds.org_name) {
              const currentOrg = yield* getOrg({ organization_id: output.org_id }).pipe(
                catchNotFound,
              );
              if (currentOrg) {
                orgChanged = currentOrg.name !== news.org_name;
              }
            }
          }
          if (orgChanged) {
            return { action: "replace" } as const;
          }
        }),
        list: () =>
          Stream.runCollect(Projects.getProject.items({})).pipe(
            Effect.map((chunk) => Array.from(chunk)),
          ),
        lookup: Effect.fn(function* (query) {
          if (query.id) {
            return yield* get({ project_id: query.id }).pipe(catchNotFound);
          }
          if (query.name) {
            const items = yield* Stream.runCollect(
              Projects.getProject.items({
                project_name: query.name,
                org_name: query.org_name,
              }),
            );
            return Array.from(items).find((p) => p.name === query.name);
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ olds, output, previous }) {
          if (output?.id) {
            return yield* get({ project_id: output.id }).pipe(catchNotFound);
          }
          if (olds?.name) {
            const existing = yield* Projects.getProject({
              project_name: olds.name,
              org_name: olds.org_name ?? undefined,
              limit: 10,
            }).pipe(
              Effect.map((res) => res.objects.find((p) => p.name === olds.name)),
              catchNotFound,
            );
            if (existing) {
              return existing.id === previous?.id ? existing : Unowned(existing);
            }
          }
          return undefined;
        }),
        reconcile: Effect.fn(function* ({ olds, news, output }) {
          const observed = output?.id
            ? yield* get({ project_id: output.id }).pipe(catchNotFound)
            : undefined;

          let current = observed;
          if (current === undefined) {
            current = yield* create({
              name: news.name,
              description: news.description,
              org_name: news.org_name,
              project_group_name: news.project_group_name,
            });
          }

          if (observed !== undefined || news.settings !== undefined) {
            current = yield* update({
              project_id: current.id,
              name: news.name,
              description: news.description,
              settings: news.settings,
            });
          }

          if (observed !== undefined && olds?.project_group_name !== news.project_group_name) {
            const orgName = news.org_name ?? olds?.org_name ?? undefined;
            const findGroup = (name: string) =>
              listGroups({
                project_group_name: name,
                org_name: orgName,
                limit: 10,
              }).pipe(Effect.map((res) => res.objects.find((g) => g.name === name)));
            const newGroup = news.project_group_name
              ? yield* findGroup(news.project_group_name)
              : undefined;
            if (news.project_group_name && !newGroup) {
              return yield* new ProjectGroupNotFound({
                message: `Braintrust project group '${news.project_group_name}' was not found`,
              });
            }
            if (olds?.project_group_name) {
              const oldGroup = yield* findGroup(olds.project_group_name);
              if (oldGroup?.member_projects.includes(current.id)) {
                yield* updateGroup({
                  project_group_id: oldGroup.id,
                  remove_member_projects: [current.id],
                });
              }
            }
            if (newGroup && !newGroup.member_projects.includes(current.id)) {
              yield* updateGroup({
                project_group_id: newGroup.id,
                add_member_projects: [current.id],
              });
            }
          }

          return current;
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ project_id: output.id }).pipe(ignoreNotFound);
        }),
      };
    }),
  );
