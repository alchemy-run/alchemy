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
import { resolved, type Ref } from "./internal/Ref.ts";
import type { Providers } from "./Providers.ts";

/** A service account, by id. Accepts a `Daytona.ServiceAccount` or `{ serviceAccountId }`. */
export type ProjectServiceAccountRef = { readonly serviceAccountId: string } | string;

export interface ProjectServiceAccountProps {
  /** Project to grant access to. Defaults to the credentials' project. Changing replaces. */
  project?: Ref<ProjectRef>;
  /** Service account (`Daytona.ServiceAccount`, `{ serviceAccountId }`, or ID). Changing replaces. */
  serviceAccount: Ref<ProjectServiceAccountRef>;
}

export interface ProjectServiceAccountAttributes {
  /** Project ID. */
  projectId: string;
  /** Service account ID. */
  serviceAccountId: string;
  /** Service account name. */
  name: string;
  /** Whether access is granted implicitly. */
  implicit: boolean;
  /** When explicit access was added. */
  addedAt: string | undefined;
}

export type ProjectServiceAccount = Resource<
  "Daytona.Projects.ProjectServiceAccount",
  ProjectServiceAccountProps,
  ProjectServiceAccountAttributes,
  never,
  Providers
>;

/**
 * Grants a Daytona {@link ServiceAccount} access to a {@link Project}.
 *
 * ### Adding a Service Account to a Project
 * **Example:** Authorize a CI bot service account on a project
 * ```typescript
 * import { CiBot, Staging } from "./project.ts";
 *
 * export const BotAccess = Daytona.ProjectServiceAccount("BotAccess", {
 *   project: Staging,
 *   serviceAccount: CiBot,
 * });
 * ```
 *
 * @resource
 * @product Project
 */
export const ProjectServiceAccount = declarable<ProjectServiceAccount>()(
  Resource<ProjectServiceAccount>("Daytona.Projects.ProjectServiceAccount"),
);

const resolveServiceAccountId = (ref: Ref<ProjectServiceAccountRef>): string => {
  const val = resolved(ref);
  return typeof val === "string" ? val : val.serviceAccountId;
};

const toAttributes = (
  projectId: string,
  sa: projects.ProjectServiceAccount,
): ProjectServiceAccountAttributes => ({
  projectId,
  serviceAccountId: sa.id,
  name: sa.name,
  implicit: sa.implicit,
  addedAt: sa.added_at ?? undefined,
});

const cpAuth = withControlPlaneAuth("Daytona.Projects.ProjectServiceAccount");

const findProjectSa = (projectId: string, serviceAccountId: string) =>
  cpAuth(
    projects.listProjectServiceAccounts.items({ project_id: projectId }).pipe(
      Stream.filter((sa) => sa.id === serviceAccountId),
      Stream.runHead,
      Effect.map((opt) => (opt._tag === "Some" ? opt.value : undefined)),
    ),
  );

export const ProjectServiceAccountProvider = () =>
  Provider.effect(
    ProjectServiceAccount,
    Effect.succeed({
      stables: ["projectId", "serviceAccountId"],
      diff: Effect.fn(function* ({ news, output }) {
        if (output === undefined) return undefined;
        // Project and service account IDs are stable, so a pending one means it
        // is being created or replaced: move with it.
        const props = news as ProjectServiceAccountProps;
        if (parentPending(props.project) || parentPending(props.serviceAccount)) {
          return { action: "replace" } as const;
        }
        if (!isResolved(news)) return undefined;
        const saId = resolveServiceAccountId(news.serviceAccount);
        if ((yield* movesProject(news.project, output)) || saId !== output.serviceAccountId) {
          return { action: "replace" } as const;
        }
      }),
      read: Effect.fn(function* ({ olds, output, previous }) {
        const projectId = output?.projectId ?? (yield* projectIdFor(olds?.project));
        const saId =
          output?.serviceAccountId ??
          (olds ? resolveServiceAccountId(olds.serviceAccount) : undefined);
        if (saId === undefined) return undefined;
        const found = yield* findProjectSa(projectId, saId);
        if (found === undefined || found.implicit) return undefined;
        const attrs = toAttributes(projectId, found);
        if (output !== undefined) return attrs;
        if (
          previous !== undefined &&
          previous.projectId === projectId &&
          previous.serviceAccountId === saId
        ) {
          return attrs;
        }
        return Unowned(attrs);
      }),
      reconcile: Effect.fn(function* ({ news }) {
        const projectId = yield* projectIdFor(news.project);
        const saId = resolveServiceAccountId(news.serviceAccount);
        const existing = yield* findProjectSa(projectId, saId);
        if (existing === undefined || existing.implicit) {
          yield* cpAuth(
            projects.addProjectServiceAccount({
              project_id: projectId,
              service_account_id: saId,
            }),
          );
        }
        const observed = yield* findProjectSa(projectId, saId);
        if (observed !== undefined) return toAttributes(projectId, observed);
        return {
          projectId,
          serviceAccountId: saId,
          name: "",
          implicit: false,
          addedAt: undefined,
        };
      }),
      delete: Effect.fn(function* ({ output }) {
        yield* cpAuth(
          projects
            .removeProjectServiceAccount({
              project_id: output.projectId,
              service_account_id: output.serviceAccountId,
            })
            .pipe(Effect.catchTag("NotFound", () => Effect.void)),
        );
      }),
    }),
  );
