import * as management from "@distilled.cloud/convex/management";
import { OwnedBySomeoneElse, Unowned } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { Stack } from "alchemy/Stack";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { team } from "./Credentials.ts";
import { createOnce } from "./internal/retry.ts";
import { isOwnershipTag, ownershipTag } from "./internal/tags.ts";
import { assertTeam } from "./internal/team.ts";
import type { Providers } from "./Providers.ts";

/** Convex deletes a project's deployments with it, so this resource refuses while a prod one exists. */
export class ProjectHasProductionDeployment extends Data.TaggedError(
  "ProjectHasProductionDeployment",
)<{
  readonly message: string;
  readonly projectId: number;
}> {}

/** Several projects have the name, and either none or more than one carries this resource's tag, so there is no telling which is meant. */
export class AmbiguousProjectName extends Data.TaggedError("AmbiguousProjectName")<{
  readonly message: string;
  readonly projectName: string;
  readonly projectIds: ReadonlyArray<number>;
}> {}

export interface ProjectProps {
  /**
   * Project name, as shown in the dashboard. Spaces and punctuation are
   * allowed. If omitted, a unique name is generated from the stack, stage and
   * logical ID. Changing it renames the project in place.
   */
  name?: string;
  /**
   * URL slug. Convex derives one from the name at creation. A later rename
   * leaves the slug alone unless this is set.
   */
  slug?: string;
  /**
   * Project tags. Letters, numbers, `-` and `_` only. An ownership tag is
   * always added beside these.
   */
  tags?: string[];
}

export interface ProjectAttributes {
  /** Numeric project ID. */
  projectId: number;
  /** Project name. */
  name: string;
  /** URL slug. */
  slug: string;
  /** Numeric ID of the owning team. */
  teamId: number;
  /** Slug of the owning team. */
  teamSlug: string;
  /** Tags on the project, including the ownership tag. */
  tags: string[];
}

export type Project = Resource<"Convex.Project", ProjectProps, ProjectAttributes, never, Providers>;

/**
 * A Convex project. It holds deployments, which hold the data.
 *
 * :::caution
 * A project defaults to `retain`, so `alchemy destroy` leaves it and its data
 * in place. Pipe it through `RemovalPolicy.destroy()` to remove it.
 * :::
 *
 * ### Creating a Project
 * **Example:** Project with a generated name
 * ```typescript
 * const project = yield* Convex.Project("App");
 * ```
 *
 * **Example:** Named project with tags
 * ```typescript
 * const project = yield* Convex.Project("App", {
 *   name: "my-app",
 *   tags: ["web"],
 * });
 * ```
 *
 * ### Keeping or Removing a Project
 * **Example:** Remove the project on destroy
 * ```typescript
 * const project = yield* Convex.Project("App").pipe(RemovalPolicy.destroy());
 * ```
 *
 * **Example:** Remove it in every stage but prod
 * ```typescript
 * const stack = yield* Stack;
 * const project = yield* Convex.Project("App").pipe(
 *   RemovalPolicy.retain(stack.stage === "prod"),
 * );
 * ```
 *
 * ### Renaming a Project
 * Changing `name` renames the project in place. The slug stays unless you set
 * `slug`, so URLs that use it keep working.
 *
 * **Example:** Rename and set a new slug
 * ```typescript
 * const project = yield* Convex.Project("App", {
 *   name: "My App",
 *   slug: "my-app",
 * });
 * ```
 *
 * ### Adding Deployments
 * **Example:** A project with one preview per stage
 * ```typescript
 * const project = yield* Convex.Project("App");
 * const preview = yield* Convex.Deployment("Preview", { project, type: "preview" });
 * ```
 *
 * ### Adoption and Deletion
 * Convex allows two projects with one name, so a deploy looks for the name
 * first. A project of that name without Alchemy's tag fails with
 * `OwnedBySomeoneElse` unless you deploy with `--adopt`. Several projects of
 * that name, none of which carries this resource's tag, fail with
 * `AmbiguousProjectName`, which lists their IDs.
 *
 * Deleting a project deletes its deployments and their data, so a project with
 * a prod deployment refuses until that deployment is gone.
 *
 * @see https://docs.convex.dev/management-api
 *
 * @resource
 * @product Projects
 */
export const Project = Resource<Project>("Convex.Project", { defaultRemovalPolicy: "retain" });

const toAttrs = (project: management.ProjectResponse): ProjectAttributes => ({
  projectId: project.id,
  name: project.name,
  slug: project.slug,
  teamId: project.teamId,
  teamSlug: project.teamSlug,
  tags: [...(project.tags ?? [])],
});

/** Every project in the team with exactly this name, because Convex allows duplicates. */
const findByName = Effect.fn(function* (teamId: number, name: string) {
  const items = yield* Stream.runCollect(management.listProjects.items({ teamId, q: name }));
  return Array.from(items).filter((item) => item.name === name);
});

/**
 * The project a name means to this resource: the one carrying its tag, or
 * else the only one of that name. More than one candidate is never picked
 * from, because nothing in the list order says which.
 */
const select = Effect.fn(function* (teamId: number, name: string, tag: string) {
  const found = yield* findByName(teamId, name);
  const tagged = found.filter((project) => project.tags?.includes(tag));
  const owned = tagged.length > 0;
  const candidates = owned ? tagged : found;
  if (candidates.length > 1) {
    const projectIds = candidates.map((project) => project.id);
    return yield* new AmbiguousProjectName({
      projectName: name,
      projectIds,
      message: owned
        ? `Convex has ${candidates.length} projects named "${name}" with this resource's tag (IDs ${projectIds.join(", ")}). Delete or rename the ones this stack doesn't use.`
        : `Convex has ${candidates.length} projects named "${name}" (IDs ${projectIds.join(", ")}), and none is this resource's. Rename the others, or give this project another name.`,
    });
  }
  const project = candidates[0];
  return project && { project, owned };
});

const byId = (projectId: number) =>
  management
    .getProject({ projectId })
    .pipe(Effect.catchTag("ProjectNotFound", () => Effect.undefined));

export const ProjectProvider = () =>
  Provider.effect(
    Project,
    Effect.gen(function* () {
      // Convex derives the slug from the name and caps it at 64 characters. A
      // name a deleted project once had gets a 6-character suffix (`-53bb2`),
      // so a generated name leaves room for it.
      const projectName = (id: string, name: string | undefined) =>
        name
          ? Effect.succeed(name)
          : createPhysicalName({ id, lowercase: true, maxLength: 58, delimiter: "-" });

      const tagFor = (id: string) =>
        Stack.use((stack) => Effect.sync(() => ownershipTag(stack.name, stack.stage, id)));

      return {
        stables: ["projectId", "teamId", "teamSlug"],
        // Name, slug and tags all update through PATCH, so nothing replaces.
        diff: Effect.fn(function* ({ news }) {
          if (!isResolved(news)) return undefined;
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          if (output !== undefined) {
            const project = yield* byId(output.projectId);
            return project && toAttrs(project);
          }
          const name = yield* projectName(id, olds?.name);
          const match = yield* select(yield* team, name, yield* tagFor(id));
          if (match === undefined) return undefined;
          return match.owned ? toAttrs(match.project) : Unowned(toAttrs(match.project));
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          // A project takes no required props, so `news` may be undefined.
          const props: ProjectProps = news ?? {};
          const name = yield* projectName(id, props.name ?? output?.name);
          const tag = yield* tagFor(id);
          const tags = [...new Set([...(props.tags ?? []), tag])].toSorted();

          // Observe
          const teamId = yield* team;
          let project: management.ProjectResponse | undefined;
          if (output !== undefined) {
            project = yield* byId(output.projectId);
          } else {
            // The engine's read found no project, so one without this
            // resource's tag appeared since, and nothing approved taking it.
            const match = yield* select(teamId, name, tag);
            if (match !== undefined && !match.owned) {
              return yield* new OwnedBySomeoneElse({
                resourceType: "Convex.Project",
                logicalId: id,
                physicalName: String(match.project.id),
                message: `Convex project "${name}" (ID ${match.project.id}) appeared during this deploy and isn't this resource's. Deploy again, with --adopt to take it over.`,
              });
            }
            project = match?.project;
          }

          // A 404 may mean another team's project, and creating here would leave
          // the original behind with a twin beside it.
          if (project === undefined && output !== undefined) {
            yield* assertTeam(output.teamId, `project ${output.name}`);
          }

          // Ensure. A duplicate name makes a second project rather than
          // failing, so the read above is the only guard.
          if (project === undefined) {
            yield* session.note(`Creating project ${name}...`);
            const created = yield* createOnce(
              management.createProject({ teamId, projectName: name, tags }),
            );
            project = yield* management.getProject({ projectId: created.projectId });
          }

          // Sync. `tags` replaces the whole list.
          const patch = {
            ...(project.name !== name ? { name } : {}),
            ...(props.slug !== undefined && props.slug !== project.slug
              ? { slug: props.slug }
              : {}),
            ...(!deepEqual([...(project.tags ?? [])].toSorted(), tags) ? { tags } : {}),
          };
          if (Object.keys(patch).length > 0) {
            yield* session.note(`Updating project ${name}...`);
            yield* management.updateProject({ projectId: project.id, ...patch });
            project = yield* management.getProject({ projectId: project.id });
          }
          return toAttrs(project);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* assertTeam(output.teamId, `project ${output.name}`);
          const prod = yield* management
            .listDeployments({ projectId: output.projectId, deploymentType: "prod" })
            .pipe(Effect.catchTag("ProjectNotFound", () => Effect.succeed([])));
          if (prod.length > 0) {
            return yield* new ProjectHasProductionDeployment({
              projectId: output.projectId,
              message: `Project ${output.name} still has a prod deployment (${prod[0]!.name}). Delete it first.`,
            });
          }
          yield* management
            .deleteProject({ projectId: output.projectId })
            .pipe(Effect.catchTag("ProjectNotFound", () => Effect.void));
        }),
        // Only projects carrying an ownership tag, so nuke can't reach the rest of a team.
        list: Effect.fn(function* () {
          const teamId = yield* team;
          const items = yield* Stream.runCollect(management.listProjects.items({ teamId }));
          return Array.from(items)
            .filter((project) => project.tags?.some(isOwnershipTag))
            .map(toAttrs);
        }),
      };
    }),
  );
