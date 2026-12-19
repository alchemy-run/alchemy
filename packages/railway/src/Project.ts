import { Query, type UnwrapPlan } from "@distilled.cloud/core/query";
import { Railway, type Project as RailwayProject } from "@distilled.cloud/railway";
import { Unowned, stripUnowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { RailwayEnvironment } from "./Environment.ts";
import {
  environmentCreate,
  environmentDelete,
  findEnvironmentByName,
  getEnvironmentById,
} from "./EnvironmentQueries.ts";
import { sourceRowOf, type ProjectFork } from "./Fork.ts";
import { waitUntilDeleted } from "./GraphQL.ts";
import {
  createRailwayEnvironmentName,
  createRailwayName,
  matchesAlchemyPhysicalName,
  sanitizeRailwayName,
} from "./Metadata.ts";
import type { Providers } from "./Providers.ts";
import { waitOutCreateRateLimit } from "./transient.ts";

const projectFields = <E>(project: Query<RailwayProject, E>) => ({
  id: project.id,
  name: project.name,
  description: project.description,
  workspaceId: project.workspaceId,
  primaryEnvironmentId: project.primaryEnvironmentId,
  baseEnvironmentId: project.baseEnvironmentId,
  deletedAt: project.deletedAt,
});
type CloudProject = UnwrapPlan<ReturnType<typeof projectFields>>;

export interface ProjectProps {
  /**
   * Project name. Unique per workspace. If omitted, a unique name is
   * generated from the stack, stage and logical ID. Changing it updates
   * the project in place.
   */
  name?: string;
  /**
   * Workspace to create the project in. Defaults to the current token's
   * workspace (`me.workspace ?? me.workspaces[0]`). Changing it replaces
   * the project.
   */
  workspaceId?: string;
  /**
   * Human-readable description. Updates in place.
   */
  description?: string;
  /**
   * Name of the environment created with the project (Railway's default
   * is `production`). Create-only; ignored on update.
   */
  defaultEnvironmentName?: string;
  /**
   * Fork another stage of this stack instead of creating a project. The
   * Project finds the project `stage` deployed and copies its environment
   * into a new one for this stage, with its services, volumes, variables
   * and configuration. Every resource on this Project binds to its copy and
   * changes it in this environment only. Destroying this stage deletes the
   * forked environment and leaves `stage` untouched.
   *
   * Deploy `stage` first. Changing `fork` replaces the Project.
   */
  fork?: {
    /** The stage to fork, e.g. `"prod"`. */
    stage: string;
  };
}

export type Project = Resource<
  "Railway.Project",
  ProjectProps,
  {
    /** Railway project id. */
    projectId: string;
    /** Physical project name (unique per workspace). */
    name: string;
    /** Workspace the project lives in. */
    workspaceId: string;
    /**
     * The environment this stage deploys into: the primary environment
     * created with the project, or the forked environment when `fork` is set.
     */
    environmentId: string;
    /** Dashboard URL (`https://railway.com/project/{projectId}`). */
    url: string;
    /** The stage and environment this Project forked, when `fork` is set. */
    fork?: ProjectFork;
  },
  never,
  Providers,
  ProjectLookup
>;

/**
 * Props for {@link Project.lookup}: find a project this stack
 * doesn't manage by its id.
 */
export interface ProjectLookup {
  /** Railway project id. */
  projectId: string;
}

/**
 * A Railway.Project is a workspace-scoped namespace. It owns environments
 * and services. Names are unique per workspace.
 *
 * @see https://docs.railway.com/guides/projects
 *
 * ### Create a Project
 * Alchemy generates a unique name unless you pass one. `url` is the
 * dashboard URL. A production environment is created with the project —
 * do not recreate it as an Environment resource.
 *
 * **Example:** Generated name
 * ```typescript
 * const site = yield* Railway.Project("Site");
 * ```
 *
 * :::note
 * Prefer omitting `name` in tests and CI so names stay unique and
 * reclaimable.
 * :::
 *
 * ### A stable name
 * Pass `name` when you need a stable project name. Changing it later
 * updates the project in place.
 *
 * **Example:** Explicit name
 * ```typescript
 * const site = yield* Railway.Project("Site", {
 *   name: "my-site",
 * });
 * ```
 *
 * ### Description
 * `description` is optional and updates in place.
 *
 * **Example:** With description
 * ```typescript
 * const site = yield* Railway.Project("Site", {
 *   description: "production web app",
 * });
 * ```
 *
 * ### Workspace
 * Workspace defaults to the current token. Pass `workspaceId` to pin it.
 *
 * **Example:** Pin a workspace
 * ```typescript
 * const site = yield* Railway.Project("Site", {
 *   workspaceId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
 * });
 * ```
 *
 * :::caution[Changing `workspaceId` replaces the Project]
 * The Project is created in the new workspace. The old Project is deleted.
 * :::
 *
 * ### Default environment name
 * `defaultEnvironmentName` is create-only. Railway's default is
 * `production`. Extra environments (staging) are a separate Environment
 * resource.
 *
 * **Example:** Custom default environment
 * ```typescript
 * const site = yield* Railway.Project("Site", {
 *   defaultEnvironmentName: "production",
 * });
 * ```
 *
 * ### Module-scope declarations
 * Declare the Project once. Pass it into every child. Resource-valued
 * props accept the resource or an Effect producing it.
 *
 * **Example:** Module-scope Project
 * ```typescript
 * // src/project.ts
 * import * as Railway from "@alchemy.run/railway";
 *
 * export const Site = Railway.Project("Site");
 * ```
 *
 * ### Looking up an existing project
 * `Project.lookup` references a project Alchemy doesn't manage (created in
 * the Railway dashboard or by another stack). It is read during
 * plan/deploy, never created, updated or deleted.
 *
 * **Example:** Add a database to an existing project
 * ```typescript
 * const project = Railway.Project.lookup({ projectId: "a1b2c3d4-…" });
 * const db = yield* Railway.Postgres("Db", { project });
 * ```
 *
 * ### Fork another stage
 * `fork` turns a stage into a copy of another: the Project copies the
 * `prod` stage's environment, live databases and volumes included, into an
 * environment of its own. The rest of the stack is unchanged. Each service,
 * database and variable binds to its copy and deploys only there, so an
 * agent can change and test the copy while `prod` keeps serving.
 *
 * **Example:** Every stage but prod forks prod
 * ```typescript
 * import * as Alchemy from "alchemy";
 *
 * const stage = yield* Alchemy.Stage;
 * const app = yield* Railway.Project("App", {
 *   fork: stage === "prod" ? undefined : { stage: "prod" },
 * });
 * const db = yield* Railway.Postgres("Db", { project: app });
 * const api = yield* Railway.Service("Api", {
 *   project: app,
 *   main: "./src/api.ts",
 * });
 * ```
 *
 * `alchemy deploy --stage agent-1` creates the fork and deploys the
 * stack's code to its copy of `Api`. `alchemy destroy --stage agent-1`
 * deletes the forked environment. A resource `prod` doesn't have is created
 * in the fork only.
 *
 * @resource
 * @product Project
 */
export const Project = Resource<Project>("Railway.Project");

export class ProjectNotCreated extends Data.TaggedError("Railway.ProjectNotCreated")<{
  resourceName: string;
}> {}

export class ProjectForkSourceNotFound extends Data.TaggedError(
  "Railway.ProjectForkSourceNotFound",
)<{
  stage: string;
  message: string;
}> {}

export class ProjectForkNotCreated extends Data.TaggedError("Railway.ProjectForkNotCreated")<{
  stage: string;
  projectId: string;
}> {}

/** Workspace id from a get-by-id or list-node Project payload. */
export const workspaceIdOf = (
  project: {
    readonly workspaceId?: string | null;
    readonly workspace?: { readonly id?: string | null } | null;
  },
  fallback?: string,
): string => project.workspaceId ?? project.workspace?.id ?? fallback ?? "";

/** Primary environment id from a get-by-id or list-node Project payload. */
export const environmentIdOf = (project: {
  readonly primaryEnvironmentId?: string | null;
  readonly baseEnvironmentId?: string | null;
  readonly baseEnvironment?: { readonly id?: string | null } | null;
}): string =>
  project.primaryEnvironmentId ?? project.baseEnvironmentId ?? project.baseEnvironment?.id ?? "";

const toAttrs = (
  project: CloudProject,
  fallback?: { name?: string; workspaceId?: string; environmentId?: string },
): Project["Attributes"] => {
  const name = project.name || fallback?.name || "";
  return {
    projectId: project.id,
    name,
    workspaceId: workspaceIdOf(project, fallback?.workspaceId),
    environmentId: environmentIdOf(project) || fallback?.environmentId || "",
    url: `https://railway.com/project/${project.id}`,
  };
};

const liveEnvironments = (projectId: string, first: number) =>
  Query.items(
    Railway.environments({ projectId, first }).pipe(
      Query.map((env) => ({ id: env.id, deletedAt: env.deletedAt })),
    ),
  );

const fillEnvironmentId = (attrs: Project["Attributes"]) => {
  if (attrs.environmentId.length > 0) return Effect.succeed(attrs);
  return liveEnvironments(attrs.projectId, 5).pipe(
    Stream.filter((env) => env.deletedAt == null),
    Stream.take(1),
    Stream.runHead,
    Effect.map((option) =>
      option._tag === "Some" ? { ...attrs, environmentId: option.value.id } : attrs,
    ),
    Effect.catchTag("RailwayNotFound", () => Effect.succeed(attrs)),
  );
};

const resolveName = (id: string, name: string | undefined, existing?: string) =>
  Effect.gen(function* () {
    if (name !== undefined) return sanitizeRailwayName(name);
    if (existing !== undefined) return existing;
    return yield* createRailwayName(id);
  });

const isGone = (project: CloudProject | undefined) =>
  project === undefined || project.deletedAt != null;

const readProject = Query.fn((id: string) => projectFields(Railway.project({ id })));

const getById = (projectId: string) =>
  readProject(projectId).pipe(
    Effect.map((project) => (isGone(project) ? undefined : project)),
    Effect.catchTag("RailwayNotFound", () => Effect.undefined),
  );

const currentWorkspaceId = Effect.fn(function* () {
  const env = yield* yield* RailwayEnvironment;
  return env.workspaceId;
});

const projectCreate = Query.fn(
  (input: {
    name: string;
    workspaceId: string;
    description?: string;
    defaultEnvironmentName?: string;
  }) => projectFields(Railway.projectCreate({ input })),
);

export const createProject = (input: {
  name: string;
  workspaceId: string;
  description?: string;
  defaultEnvironmentName?: string;
}) =>
  waitOutCreateRateLimit(
    projectCreate({
      name: input.name,
      workspaceId: input.workspaceId,
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.defaultEnvironmentName !== undefined
        ? { defaultEnvironmentName: input.defaultEnvironmentName }
        : {}),
    }),
  );

const projectUpdate = Query.fn((id: string, input: { name?: string; description?: string }) =>
  projectFields(Railway.projectUpdate({ id, input })),
);

const projectDelete = Query.fn((id: string) => Railway.projectDelete({ id }));

const workspaceProjects = (workspaceId: string) =>
  Query.items(
    Railway.projects({ workspaceId, first: 50, includeDeleted: false }).pipe(
      Query.map(projectFields),
    ),
  );

const findByName = (workspaceId: string, name: string) =>
  workspaceProjects(workspaceId).pipe(
    Stream.filter((project) => !isGone(project) && project.name === name),
    Stream.take(1),
    Stream.runHead,
    Effect.map((option) => (option._tag === "Some" ? option.value : undefined)),
  );

/**
 * Workspace projects Alchemy owns. Distilled `projects.items` plus the
 * physical-name filter — Railway has no tags. No lock, no retry override.
 */
export const ownedProjects = Effect.fn(function* () {
  const workspaceId = yield* currentWorkspaceId();
  const projects = yield* workspaceProjects(workspaceId).pipe(Stream.runCollect);
  return Array.from(projects)
    .filter((project) => !isGone(project) && matchesAlchemyPhysicalName(project.name))
    .map((project) => toAttrs(project, { workspaceId }));
});

export const listOwnedProjects = ownedProjects;

/**
 * Live environment ids under a project, including the stamped primary.
 * `list()` walks these so partition environments are not invisible.
 */
export const projectEnvironmentIds = (project: { projectId: string; environmentId: string }) =>
  liveEnvironments(project.projectId, 50).pipe(
    Stream.filter((env) => env.deletedAt == null),
    Stream.map((env) => env.id),
    Stream.runCollect,
    Effect.map((ids) => {
      const set = new Set(Array.from(ids));
      if (project.environmentId.length > 0) {
        set.add(project.environmentId);
      }
      return Array.from(set);
    }),
    Effect.catchTag("RailwayNotFound", () =>
      Effect.succeed(project.environmentId.length > 0 ? [project.environmentId] : []),
    ),
  );

/**
 * Observe a Project from its last known attributes or its props. `lookup`
 * passes the ids it was given as a partial `output`, as a refresh would.
 */
const readProjectAttributes = Effect.fn(function* ({
  id,
  olds,
  output,
}: {
  id: string;
  olds?: ProjectProps;
  output?: Partial<Project["Attributes"]>;
}) {
  const name = yield* resolveName(id, olds?.name, output?.name);
  const workspaceId = output?.workspaceId ?? olds?.workspaceId ?? (yield* currentWorkspaceId());
  const found =
    (output?.projectId !== undefined ? yield* getById(output.projectId) : undefined) ??
    (yield* findByName(workspaceId, name));
  if (found === undefined) return undefined;
  const attrs = yield* fillEnvironmentId(
    toAttrs(found, { name, workspaceId, environmentId: output?.environmentId }),
  );
  if (output !== undefined) return attrs;
  return matchesAlchemyPhysicalName(found.name) ? attrs : Unowned(attrs);
});

/**
 * The project the source stage deployed, read from that stage's state for
 * this same Project and confirmed live.
 */
const forkSource = Effect.fn(function* (stage: string) {
  const row = yield* sourceRowOf(stage);
  const attrs = row?.attr as Partial<Project["Attributes"]> | undefined;
  const project =
    attrs?.projectId !== undefined && attrs.projectId.length > 0
      ? yield* getById(attrs.projectId)
      : undefined;
  if (attrs === undefined || attrs.environmentId === undefined || project === undefined) {
    return yield* new ProjectForkSourceNotFound({
      stage,
      message: `Railway.Project can't fork stage '${stage}': it has no deployed project. Deploy stage '${stage}' first.`,
    });
  }
  return { project, environmentId: attrs.environmentId };
});

const forkAttrs = (
  project: CloudProject,
  environmentId: string,
  fork: ProjectFork,
): Project["Attributes"] => ({
  ...toAttrs(project),
  environmentId,
  url: `https://railway.com/project/${project.id}?environmentId=${environmentId}`,
  fork,
});

/** The forked environment this stage owns, by its recorded id or its name. */
const observeFork = Effect.fn(function* (
  id: string,
  projectId: string,
  output: Partial<Project["Attributes"]> | undefined,
) {
  const recorded =
    output?.fork !== undefined && output.environmentId !== undefined
      ? yield* getEnvironmentById(output.environmentId, projectId)
      : undefined;
  return (
    recorded ?? (yield* findEnvironmentByName(projectId, yield* createRailwayEnvironmentName(id)))
  );
});

/**
 * A forked Project: observe the source stage's project, ensure this stage's
 * copy of its environment, and touch nothing project-wide, which the source
 * stage owns.
 */
const reconcileFork = Effect.fn(function* ({
  id,
  stage,
  output,
}: {
  id: string;
  stage: string;
  output: Project["Attributes"] | undefined;
}) {
  const source = yield* forkSource(stage);
  const projectId = source.project.id;
  let environment = yield* observeFork(id, projectId, output);
  if (environment === undefined) {
    const name = yield* createRailwayEnvironmentName(id);
    environment =
      (yield* waitOutCreateRateLimit(
        environmentCreate({ name, projectId, sourceEnvironmentId: source.environmentId }),
      ).pipe(Effect.catchTag("RailwayValidationError", () => Effect.undefined))) ??
      (yield* findEnvironmentByName(projectId, name));
  }
  if (environment === undefined) {
    return yield* new ProjectForkNotCreated({ stage, projectId });
  }
  return forkAttrs(source.project, environment.id, {
    stage,
    sourceEnvironmentId: source.environmentId,
  });
});

export const ProjectProvider = () =>
  Provider.succeed(Project, {
    stables: ["projectId", "workspaceId", "environmentId"],

    diff: Effect.fn(function* ({ news, output }) {
      if (news === undefined || !isResolved(news)) return undefined;
      if (output === undefined) return undefined;
      const workspaceChanged =
        news.workspaceId !== undefined && news.workspaceId !== output.workspaceId;
      if (workspaceChanged || news.fork?.stage !== output.fork?.stage) {
        return { action: "replace" as const };
      }
      return undefined;
    }),

    lookup: ({ projectId }) =>
      // The ids find it; an empty name only stops `read` deriving a physical
      // name, which needs a deploy's resource context. Railway answers an id
      // it doesn't know with Not Authorized, so that is a miss too.
      readProjectAttributes({ id: projectId, output: { projectId, name: "" } }).pipe(
        Effect.map((attrs) => (attrs === undefined ? undefined : stripUnowned(attrs))),
        Effect.catchTag("RailwayForbidden", () => Effect.undefined),
      ),

    read: Effect.fn(function* ({ id, olds, output }) {
      const stage = olds?.fork?.stage ?? output?.fork?.stage;
      if (stage === undefined) return yield* readProjectAttributes({ id, olds, output });
      const projectId = output?.projectId ?? (yield* forkSource(stage)).project.id;
      const project = yield* getById(projectId);
      const environment =
        project !== undefined ? yield* observeFork(id, projectId, output) : undefined;
      if (project === undefined || environment === undefined) return undefined;
      const fork = output?.fork ?? {
        stage,
        sourceEnvironmentId: (yield* forkSource(stage)).environmentId,
      };
      return forkAttrs(project, environment.id, fork);
    }),

    list: listOwnedProjects,

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const props = news ?? {};
      if (props.fork !== undefined) {
        return yield* reconcileFork({ id, stage: props.fork.stage, output });
      }
      const name = yield* resolveName(id, props.name, output?.name);
      const workspaceId = props.workspaceId ?? output?.workspaceId ?? (yield* currentWorkspaceId());

      let current: CloudProject | undefined =
        output?.projectId !== undefined ? yield* getById(output.projectId) : undefined;
      if (current === undefined) {
        current = yield* findByName(workspaceId, name);
      }

      if (current === undefined) {
        const created = yield* createProject({
          name,
          workspaceId,
          ...(props.description !== undefined ? { description: props.description } : {}),
          ...(props.defaultEnvironmentName !== undefined
            ? { defaultEnvironmentName: props.defaultEnvironmentName }
            : {}),
        }).pipe(Effect.catchTag("RailwayValidationError", () => Effect.undefined));
        current = created ?? (yield* findByName(workspaceId, name));
      }

      if (current === undefined || isGone(current)) {
        return yield* new ProjectNotCreated({ resourceName: name });
      }

      const nameChanged = current.name !== name;
      const observedDescription = current.description ?? undefined;
      const descriptionChanged =
        props.description !== undefined && props.description !== observedDescription;
      if (nameChanged || descriptionChanged) {
        current = yield* projectUpdate(current.id, {
          ...(nameChanged ? { name } : {}),
          ...(descriptionChanged ? { description: props.description } : {}),
        });
      }

      return yield* fillEnvironmentId(
        toAttrs(current, { name, workspaceId, environmentId: output?.environmentId }),
      );
    }),

    delete: Effect.fn(function* ({ output }) {
      const projectId = output.projectId;
      if (projectId.length === 0) return;
      if (output.fork !== undefined) {
        // The project belongs to the stage this one forked: delete only the
        // forked environment, with every copy in it.
        const environmentId = output.environmentId;
        yield* environmentDelete(environmentId).pipe(
          Effect.catchTag("RailwayNotFound", () => Effect.void),
        );
        yield* waitUntilDeleted(
          "Environment",
          environmentId,
          getEnvironmentById(environmentId, projectId).pipe(Effect.map((env) => env === undefined)),
        );
        return;
      }
      yield* projectDelete(projectId).pipe(Effect.catchTag("RailwayNotFound", () => Effect.void));
      yield* waitUntilDeleted(
        "Project",
        projectId,
        getById(projectId).pipe(Effect.map((project) => project === undefined)),
      );
    }),
  });
