import { Query } from "@distilled.cloud/core/query";
import {
  Railway,
  type Bucket,
  type Group,
  type Service,
  type ServiceInstance,
  type VolumeInstance,
} from "@distilled.cloud/railway";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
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
    patch: unknown;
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

/**
 * A service has different volumes at one mount path in other environments,
 * so there is no single volume to give this environment an instance of.
 */
export class AmbiguousServiceVolume extends Data.TaggedError("Railway.AmbiguousServiceVolume")<{
  serviceId: string;
  mountPath: string;
  volumeIds: ReadonlyArray<string>;
}> {
  override get message() {
    return `Service ${this.serviceId} has ${this.volumeIds.length} different volumes at ${this.mountPath} in other environments (${this.volumeIds.join(", ")}); can't tell which one to share`;
  }
}

const liveEnvironments = (projectId: string) =>
  collect(
    Railway.environments({ projectId, first: 50 }).pipe(
      Query.map((environment) => ({
        id: environment.id,
        isEphemeral: environment.isEphemeral,
        deletedAt: environment.deletedAt,
      })),
    ),
  ).pipe(Effect.map((environments) => environments.filter((env) => env.deletedAt == null)));

const liveVolumeInstances = (environmentId: string, projectId: string) =>
  environmentVolumes(environmentId, projectId, (instance) => ({
    volumeId: instance.volumeId,
    serviceId: instance.serviceId,
    mountPath: instance.mountPath,
    state: instance.state,
    deletedAt: instance.deletedAt,
    isPendingDeletion: instance.isPendingDeletion,
  })).pipe(
    Effect.map((instances) =>
      instances.filter(
        (instance) =>
          instance.deletedAt == null &&
          !instance.isPendingDeletion &&
          instance.state !== "DELETED" &&
          instance.state !== "DELETING",
      ),
    ),
  );

/**
 * The volume a service already has at `mountPath` in another live
 * environment of the project, for {@link addVolumeInstance} to share.
 * Railway caps a project at 100 volumes, counting volumes rather than their
 * per-environment instances, so every environment gets an instance of one
 * volume, as Railway's own environments do. A volume of a non-ephemeral
 * environment wins over a PR environment's. `undefined` when no other
 * environment has one.
 */
export const sharedServiceVolume = (input: {
  projectId: string;
  environmentId: string;
  serviceId: string;
  mountPath: string;
}) =>
  Effect.gen(function* () {
    const environments = (yield* liveEnvironments(input.projectId)).filter(
      (env) => env.id !== input.environmentId,
    );
    const permanent = new Set<string>();
    const ephemeral = new Set<string>();
    for (const env of environments) {
      const instances = yield* liveVolumeInstances(env.id, input.projectId);
      for (const instance of instances) {
        if ((instance.serviceId ?? undefined) !== input.serviceId) continue;
        if (instance.mountPath !== input.mountPath) continue;
        (env.isEphemeral ? ephemeral : permanent).add(instance.volumeId);
      }
    }
    const volumeIds = Array.from(permanent.size > 0 ? permanent : ephemeral);
    if (volumeIds.length > 1) {
      return yield* new AmbiguousServiceVolume({
        serviceId: input.serviceId,
        mountPath: input.mountPath,
        volumeIds,
      });
    }
    return volumeIds[0];
  });

/**
 * Give an environment an instance of an existing volume, mounted on the
 * service: an empty disk of its own, as Railway's environment forks do.
 * `isCreated` materialises the instance; the mount alone doesn't. The commit
 * deploys the service, because Railway attaches a volume only when the
 * service deploys.
 */
export const addVolumeInstance = (input: {
  environmentId: string;
  serviceId: string;
  volumeId: string;
  mountPath: string;
}) =>
  withEnvironmentConfigLock(
    input.environmentId,
    environmentPatchCommit({
      environmentId: input.environmentId,
      commitMessage: "Add volume instance",
      patch: {
        volumes: { [input.volumeId]: { isCreated: true } },
        services: {
          [input.serviceId]: {
            volumeMounts: { [input.volumeId]: { mountPath: input.mountPath } },
          },
        },
      },
    }),
  );

/**
 * Whether a live environment other than `environmentId` holds an instance of
 * the volume. A volume's name and its deletion are project-wide, so a shared
 * volume is neither renamed nor deleted from one environment.
 */
export const volumeSharedElsewhere = (input: {
  projectId: string;
  environmentId: string;
  volumeId: string;
}) =>
  Effect.gen(function* () {
    const environments = (yield* liveEnvironments(input.projectId)).filter(
      (env) => env.id !== input.environmentId,
    );
    for (const env of environments) {
      const instances = yield* liveVolumeInstances(env.id, input.projectId);
      if (instances.some((instance) => instance.volumeId === input.volumeId)) return true;
    }
    return false;
  });

const removeVolumeInstance = (input: { environmentId: string; volumeId: string }) =>
  withEnvironmentConfigLock(
    input.environmentId,
    environmentPatchCommit({
      environmentId: input.environmentId,
      commitMessage: "Remove volume instance",
      patch: { volumes: { [input.volumeId]: { isDeleted: true } } },
    }),
  );

/**
 * Run `volumeDelete`, or remove only `environmentId`'s instance of the volume
 * while another live environment holds one: `volumeDelete` deletes a volume
 * in every environment. Checking again after removing the instance lets the
 * last of several environments deleted at once delete the volume.
 */
export const deleteVolumeInEnvironment = <E, R>(
  input: { projectId: string; environmentId: string; volumeId: string },
  volumeDelete: Effect.Effect<unknown, E, R>,
) =>
  Effect.gen(function* () {
    if (yield* volumeSharedElsewhere(input)) {
      yield* removeVolumeInstance(input);
      if (yield* volumeSharedElsewhere(input)) return;
    }
    yield* volumeDelete;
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
