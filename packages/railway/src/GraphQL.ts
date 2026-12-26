import { Query } from "@distilled.cloud/core/query";
import {
  Railway,
  type Bucket,
  type EnvironmentConfig,
  type Group,
  type Service,
  type ServiceInstance,
  type VolumeInstance,
} from "@distilled.cloud/railway";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { forkOf } from "./Fork.ts";
import { withEnvironmentConfigLock } from "./transient.ts";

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

/**
 * Whether an environment other than `environmentId` holds an instance of the
 * volume behind `volumeInstanceId`. A forked environment shares its volumes
 * with the environment it copied, each with an instance of its own.
 */
export const volumeSharedWithOtherEnvironments = (
  volumeInstanceId: string,
  environmentId: string,
) =>
  collect(
    Railway.volumeInstance({ id: volumeInstanceId })
      .volume.volumeInstances({ first: 50 })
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

/**
 * Delete one environment's instance of a volume and its data, leaving the
 * volume and its other environments' instances. `volumeDelete` would delete
 * the volume in every environment.
 */
export const deleteVolumeInstance = (environmentId: string, volumeId: string) =>
  withEnvironmentConfigLock(
    environmentId,
    environmentPatchCommit({
      environmentId,
      commitMessage: "Delete volume instance",
      patch: { volumes: { [volumeId]: { isDeleted: true } } },
    }),
  );

/**
 * Railway names a service or volume once for every environment. A
 * resource on a forked Project shares its copy with the stage it forked,
 * so renaming it there would rename the source's too.
 */
export class ForkRenameRefused extends Data.TaggedError("Railway.ForkRenameRefused")<{
  from: string;
  to: string;
  message: string;
}> {}

const refuseForkRename = (from: string, to: string, kind: string) =>
  new ForkRenameRefused({
    from,
    to,
    message: `Can't rename ${kind} '${from}' to '${to}' on a forked Railway.Project: the stage it forked shares the ${kind}, and Railway would rename it there too. Rename it in that stage.`,
  });

/** Fail with {@link ForkRenameRefused} before renaming a forked, shared service. */
export const guardForkServiceRename = Effect.fn(function* (input: {
  project: unknown;
  environmentId: string;
  serviceId: string;
  from: string;
  to: string;
}) {
  if (forkOf(input.project) === undefined) return;
  if (!(yield* sharedWithOtherEnvironments(input.serviceId, input.environmentId))) return;
  return yield* refuseForkRename(input.from, input.to, "service");
});

/** Fail with {@link ForkRenameRefused} before renaming a forked, shared volume. */
export const guardForkVolumeRename = Effect.fn(function* (input: {
  project: unknown;
  environmentId: string;
  volumeInstanceId: string;
  from: string;
  to: string;
}) {
  if (forkOf(input.project) === undefined) return;
  if (!(yield* volumeSharedWithOtherEnvironments(input.volumeInstanceId, input.environmentId))) {
    return;
  }
  return yield* refuseForkRename(input.from, input.to, "volume");
});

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

/** A delete remains pending until its read path confirms absence. */
export class ResourceDeletionPending extends Data.TaggedError("Railway.ResourceDeletionPending")<{
  resourceType: string;
  resourceId: string;
}> {}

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
