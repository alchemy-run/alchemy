import { Query } from "@distilled.cloud/core/query";
import {
  Railway,
  type Bucket,
  type EnvironmentConfig,
  type GqlTransport,
  type Group,
  type Service,
  type ServiceInstance,
  type VolumeInstance,
} from "@distilled.cloud/railway";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { resolveAmbientWorkspaceId, withEnvironmentConfigLock } from "./transient.ts";

/**
 * Collect every node of a connection. `select` projects one node, e.g.
 * `(service) => ({ id: service.id, name: service.name })`.
 */
const collect = <Item, Error>(connection: Query<ReadonlyArray<Item> | null, Error>) =>
  Stream.runCollect(Query.items(connection)).pipe(Effect.map((items) => Array.from(items)));

/** Every service of a project, projected by `select`. */
export const projectServices = <Mapped>(
  projectId: string,
  select: (service: Query<Service>) => Mapped,
) => collect(Railway.project({ id: projectId }).services({ first: 50 }).pipe(Query.map(select)));

/** Every bucket of a project, projected by `select`. */
export const projectBuckets = <Mapped>(
  projectId: string,
  select: (bucket: Query<Bucket>) => Mapped,
) => collect(Railway.project({ id: projectId }).buckets({ first: 50 }).pipe(Query.map(select)));

/** Every group of a project, projected by `select`. */
export const projectGroups = <Mapped>(projectId: string, select: (group: Query<Group>) => Mapped) =>
  collect(Railway.project({ id: projectId }).groups({ first: 50 }).pipe(Query.map(select)));

/**
 * An environment's `config`: the document Railway's own IaC reads and
 * {@link environmentPatchCommit} patches. Pass `projectId` when it is known.
 */
export const readEnvironmentConfig = Query.fn((args: { id: string; projectId?: string }) => ({
  config: Railway.environment(args).config,
}));

/**
 * Merge `patch` into an environment's config. `skipDeploys` commits without
 * starting a deploy. Wrap a read-modify-commit in `withEnvironmentConfigLock`.
 */
export const environmentPatchCommit = Query.fn(
  (input: {
    environmentId: string;
    commitMessage: string;
    patch: EnvironmentConfig;
    skipDeploys?: boolean;
  }) => Railway.environmentPatchCommit(input),
);

/**
 * Add an existing service's instance to an environment. Railway doesn't fan an
 * existing service out to other environments, so a database another
 * environment created can have no instance here; this adds one, as Railway's
 * own IaC does.
 */
export const addServiceInstance = (environmentId: string, serviceId: string, image: string) =>
  withEnvironmentConfigLock(
    environmentId,
    environmentPatchCommit({
      environmentId,
      commitMessage: "Add service instance",
      patch: { services: { [serviceId]: { source: { image } } } },
    }),
  );

/**
 * Whether an environment other than `environmentId` holds an instance of the
 * service. A database {@link addServiceInstance} shared with another
 * environment keeps its volume when this environment's copy is deleted.
 */
export const sharedWithOtherEnvironments = (serviceId: string, environmentId: string) =>
  collect(
    Railway.service({ id: serviceId })
      .serviceInstances({ first: 50 })
      .pipe(
        Query.map((instance) => ({
          environmentId: instance.environmentId,
          deletedAt: instance.deletedAt,
        })),
      ),
  ).pipe(
    Effect.map((instances) =>
      instances.some(
        (instance) => instance.deletedAt == null && instance.environmentId !== environmentId,
      ),
    ),
    Effect.catchTag("RailwayNotFound", () => Effect.succeed(false)),
  );

const environmentDeleted = Query.fn((id: string, projectId: string) => ({
  deletedAt: Railway.environment({ id, projectId }).deletedAt,
}));

/** Volumes are read through their environment so access checks remain scoped. */
export const environmentVolumes = <Mapped>(
  environmentId: string,
  projectId: string,
  select: (volume: Query<VolumeInstance>) => Mapped,
) =>
  Effect.gen(function* () {
    const { deletedAt } = yield* environmentDeleted(environmentId, projectId);
    if (deletedAt !== null) return [];
    return yield* collect(
      Railway.environment({ id: environmentId, projectId })
        .volumeInstances({ first: 50 })
        .pipe(Query.map(select)),
    );
  });

/** Enumerate existing service instances without probing absent service/environment pairs. */
export const environmentServiceInstances = <Mapped>(
  environmentId: string,
  projectId: string,
  select: (instance: Query<ServiceInstance>) => Mapped,
) =>
  Effect.gen(function* () {
    const { deletedAt } = yield* environmentDeleted(environmentId, projectId);
    if (deletedAt !== null) return [];
    return yield* collect(
      Railway.environment({ id: environmentId, projectId })
        .serviceInstances({ first: 50 })
        .pipe(Query.map(select)),
    );
  });

export const workspaceProjectStatuses = (workspaceId: string) =>
  collect(
    Railway.projects({ workspaceId, first: 50, includeDeleted: false }).pipe(
      Query.map((project) => ({
        id: project.id,
        deletedAt: project.deletedAt,
      })),
    ),
  );

const isDeletedProjectForbidden = (
  projectId: string,
  workspaceId?: string,
): Effect.Effect<boolean, never, GqlTransport> =>
  Effect.gen(function* () {
    const resolvedWorkspaceId = yield* resolveAmbientWorkspaceId(workspaceId);
    if (resolvedWorkspaceId === undefined) return false;
    const projects = yield* Effect.result(workspaceProjectStatuses(resolvedWorkspaceId));
    if (Result.isFailure(projects)) return false;
    return !projects.success.some(
      (project) => project.id === projectId && project.deletedAt == null,
    );
  });

/**
 * Railway now answers `RailwayForbidden` (`Not Authorized`) for deleted or
 * non-existent projects on `project(id)`, `projectDelete(id)`,
 * `environment(id)`, `environmentDelete(id)`, and `environments(projectId)`.
 * Recover with `fallback` only after confirming the project is absent from
 * the workspace's live projects; otherwise re-fail with `error`.
 */
export const recoverDeletedProject = <A, E>(
  projectId: string,
  error: E,
  fallback: A,
  workspaceId?: string,
): Effect.Effect<A, E, GqlTransport> =>
  isDeletedProjectForbidden(projectId, workspaceId).pipe(
    Effect.flatMap((deleted) => (deleted ? Effect.succeed(fallback) : Effect.fail(error))),
  );

/** A delete remains pending until its read path confirms absence. */
export class ResourceDeletionPending extends Data.TaggedError("Railway.ResourceDeletionPending")<{
  resourceType: string;
  resourceId: string;
}> {
  override get message(): string {
    return `${this.resourceType} ${this.resourceId} is still present after deletion`;
  }
}

export const waitUntilDeleted = <E, R>(
  resourceType: string,
  resourceId: string,
  absent: Effect.Effect<boolean, E, R>,
  times: 4 | 8 | 10 = 8,
) =>
  absent.pipe(
    Effect.repeat({ schedule: Schedule.spaced("1 second"), until: (gone) => gone, times }),
    Effect.flatMap((gone) =>
      gone ? Effect.void : Effect.fail(new ResourceDeletionPending({ resourceType, resourceId })),
    ),
  );
