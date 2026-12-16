import * as projects from "@distilled.cloud/daytona/v2/projects";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import {
  movesProject,
  projectIdFor,
  withControlPlaneAuth,
  type ProjectRef,
} from "./internal/Context.ts";
import { declarable } from "./internal/Declared.ts";
import { parentPending } from "./internal/Pending.ts";
import type { Ref } from "./internal/Ref.ts";
import type { Providers } from "./Providers.ts";

export interface ProjectMemberProps {
  /** Project to grant access to. Defaults to the credentials' project. Changing replaces. */
  project?: Ref<ProjectRef>;
  /** Organization member's user ID. Changing replaces. */
  userId: string;
}

export interface ProjectMemberAttributes {
  /** Project ID. */
  projectId: string;
  /** Member user ID. */
  userId: string;
  /** Member email address. */
  email: string;
  /** Member display name, if available. */
  name: string | undefined;
  /** Whether access is granted implicitly by an org-wide role. */
  implicit: boolean;
  /** When explicit membership was added. */
  addedAt: string | undefined;
}

export type ProjectMember = Resource<
  "Daytona.Projects.ProjectMember",
  ProjectMemberProps,
  ProjectMemberAttributes,
  never,
  Providers
>;

/**
 * Grants an organization member explicit access to a Daytona {@link Project}.
 *
 * ### Adding a Project Member
 * **Example:** Grant a user access to the staging project
 * ```typescript
 * import { Staging } from "./project.ts";
 *
 * export const AliceStaging = Daytona.ProjectMember("AliceStaging", {
 *   project: Staging,
 *   userId: "usr_123",
 * });
 * ```
 *
 * @resource
 * @product Project
 */
export const ProjectMember = declarable<ProjectMember>()(
  Resource<ProjectMember>("Daytona.Projects.ProjectMember"),
);

const toAttributes = (projectId: string, m: projects.ProjectMember): ProjectMemberAttributes => ({
  projectId,
  userId: m.user_id,
  email: m.email,
  name: m.name ?? undefined,
  implicit: m.implicit,
  addedAt: m.added_at ?? undefined,
});

const cpAuth = withControlPlaneAuth("Daytona.Projects.ProjectMember");

const findMember = (projectId: string, userId: string) =>
  cpAuth(
    projects.listProjectMembers.items({ project_id: projectId }).pipe(
      Stream.filter((m) => m.user_id === userId),
      Stream.runHead,
      Effect.map((opt) => (opt._tag === "Some" ? opt.value : undefined)),
    ),
  );

export const ProjectMemberProvider = () =>
  Provider.effect(
    ProjectMember,
    Effect.succeed({
      stables: ["projectId", "userId"],
      diff: Effect.fn(function* ({ news, output }) {
        if (output === undefined) return undefined;
        // A project's ID is stable, so a pending one means it is being created
        // or replaced: move with it.
        const props = news as ProjectMemberProps;
        if (parentPending(props.project)) return { action: "replace" } as const;
        if (!isResolved(news)) return undefined;
        if ((yield* movesProject(news.project, output)) || news.userId !== output.userId) {
          return { action: "replace" } as const;
        }
      }),
      read: Effect.fn(function* ({ olds, output, previous }) {
        const projectId = output?.projectId ?? (yield* projectIdFor(olds?.project));
        const userId = output?.userId ?? olds?.userId;
        if (userId === undefined) return undefined;
        const found = yield* findMember(projectId, userId);
        if (found === undefined || found.implicit) return undefined;
        const attrs = toAttributes(projectId, found);
        if (output !== undefined) return attrs;
        if (
          previous !== undefined &&
          previous.projectId === projectId &&
          previous.userId === userId
        ) {
          return attrs;
        }
        return Unowned(attrs);
      }),
      reconcile: Effect.fn(function* ({ news }) {
        const projectId = yield* projectIdFor(news.project);
        const existing = yield* findMember(projectId, news.userId);
        if (existing === undefined || existing.implicit) {
          yield* cpAuth(
            projects.addProjectMembers({
              project_id: projectId,
              user_ids: [news.userId],
            }),
          );
        }
        const observed = yield* findMember(projectId, news.userId);
        if (observed !== undefined) return toAttributes(projectId, observed);
        return {
          projectId,
          userId: news.userId,
          email: "",
          name: undefined,
          implicit: false,
          addedAt: undefined,
        };
      }),
      delete: Effect.fn(function* ({ output }) {
        yield* cpAuth(
          projects
            .removeProjectMember({ project_id: output.projectId, user_id: output.userId })
            .pipe(Effect.catchTag("NotFound", () => Effect.void)),
        );
      }),
    }),
  );
