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
 * Create an empty canvas group and return its id. Railway refuses an
 * {@link environmentPatchCommit} whose `groups` holds a group that doesn't
 * exist yet; its own CLI creates groups with a change set, as this does.
 */
export const createGroup = Query.fn(
  (input: {
    environmentId: string;
    commitMessage: string;
    group: { name: string; color?: string; icon?: string; isCollapsed: boolean };
  }) => {
    const address = `group.${input.group.name}`;
    const result = Railway.environmentApplyChangeSet({
      environmentId: input.environmentId,
      commitMessage: input.commitMessage,
      waitForCompletion: true,
      input: {
        version: 1,
        changes: [
          {
            kind: "resource.create",
            address,
            path: `resources.${address}`,
            summary: input.commitMessage,
            severity: "safe",
            deployEffect: "none",
            resource: { address, type: "group", ...input.group },
          },
        ],
        diagnostics: [],
        declared: [address],
      },
    });
    return {
      status: result.status,
      diagnostics: result.diagnostics,
      outputs: result.changes.outputs,
    };
  },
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

interface DatabaseVolume {
  readonly projectId: string;
  readonly environmentId: string;
  readonly serviceId: string;
  readonly volumeInstanceId: string;
}

const volumeCreatedAt = Query.fn((id: string) => ({
  createdAt: Railway.volumeInstance({ id }).createdAt,
}));

/** The service's deployments since its volume was created, newest first. */
const volumeDeployments = Effect.fn(function* (volume: DatabaseVolume) {
  const { projectId, environmentId, serviceId } = volume;
  const { createdAt } = yield* volumeCreatedAt(volume.volumeInstanceId);
  const deployments = yield* collect(
    Railway.deployments({ input: { projectId, environmentId, serviceId }, first: 20 }).pipe(
      Query.map((deployment) => ({
        status: deployment.status,
        createdAt: deployment.createdAt,
      })),
    ),
  );
  return deployments
    .filter((deployment) => Date.parse(deployment.createdAt) >= Date.parse(createdAt))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
});

/**
 * Whether a database's volume still waits for a first deployment to finish.
 * Railway marks a deployment that ran and was replaced `REMOVED`.
 */
export const awaitsFirstDeployment = (volume: DatabaseVolume) =>
  volumeDeployments(volume).pipe(
    Effect.map((deployments) => {
      const latest = deployments[0]?.status;
      return (
        latest !== "FAILED" &&
        latest !== "CRASHED" &&
        !deployments.some(({ status }) => ["SUCCESS", "SLEEPING", "REMOVED"].includes(status))
      );
    }),
  );

class FirstDeploymentPending extends Data.TaggedError("Railway.FirstDeploymentPending")<{
  serviceId: string;
  status: string;
}> {}

/**
 * Wait for the first deployment on a database's volume, without ever stopping
 * it: a database stopped while it initializes an empty disk leaves a non-empty
 * one, which its next start won't initialize.
 *
 * Railway deploys a service itself when it gets a volume, so `deploy` runs only
 * when no deployment appears within a minute. The wait then allows 10 minutes,
 * as `Railway.Service` does, and returns even if the deployment is unfinished.
 */
export const waitForFirstDeployment = <E, R>(
  volume: DatabaseVolume,
  deploy: Effect.Effect<unknown, E, R>,
) =>
  Effect.gen(function* () {
    const { serviceId } = volume;
    const latest = volumeDeployments(volume).pipe(
      Effect.flatMap(([deployment]) =>
        deployment === undefined
          ? Effect.fail(new FirstDeploymentPending({ serviceId, status: "pending" }))
          : Effect.succeed(deployment),
      ),
    );
    yield* latest.pipe(
      Effect.retry({
        while: (e) => e._tag === "Railway.FirstDeploymentPending",
        times: 30,
        schedule: Schedule.spaced("2 seconds"),
      }),
      Effect.catchTag("Railway.FirstDeploymentPending", () => deploy),
    );
    yield* latest.pipe(
      Effect.flatMap(({ status }) =>
        ["SUCCESS", "FAILED", "CRASHED", "REMOVED"].includes(status)
          ? Effect.void
          : Effect.fail(new FirstDeploymentPending({ serviceId, status })),
      ),
      Effect.retry({
        while: (e) => e._tag === "Railway.FirstDeploymentPending",
        times: 60,
        schedule: Schedule.spaced("10 seconds"),
      }),
      Effect.catchTag("Railway.FirstDeploymentPending", () => Effect.void),
      Effect.timeoutOrElse({ duration: "10 minutes", orElse: () => Effect.void }),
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
