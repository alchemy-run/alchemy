import type { GqlTransport, OpaqueMapped } from "@distilled.cloud/core/graphql";
import {
  Query,
  type QueryError,
  type UnwrapOpaqueScalar,
  type UnwrapPlan,
} from "@distilled.cloud/core/query";
import {
  Railway,
  type Bucket,
  type EnvironmentConfig,
  type Group,
  type RailwayGlobalError,
  type RailwayNotFound,
  type Service,
  type ServiceInstance,
  type VolumeInstance,
} from "@distilled.cloud/railway";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { queryEnvironmentConfig, RailwayClientState } from "./internal/clientState.ts";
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

/** Input for {@link environmentPatchCommit}. */
export interface EnvironmentPatch {
  /** Railway environment id receiving the config patch. */
  environmentId: string;
  /** Commit message recorded in Railway's environment activity log. */
  commitMessage: string;
  /** Partial environment config merged into Railway's stored config. */
  patch: EnvironmentConfig;
  /** When `true`, commit the config change without triggering a deployment. */
  skipDeploys?: boolean;
}

/**
 * An environment's `config`: the document Railway's own IaC reads and
 * {@link environmentPatchCommit} patches. Pass `projectId` when it is known.
 */
export const readEnvironmentConfig = Effect.fnUntraced(function* (args: {
  id: string;
  projectId?: string;
}) {
  const state = yield* Effect.serviceOption(RailwayClientState);
  return Option.isSome(state)
    ? yield* state.value.readEnvironmentConfig(args)
    : yield* queryEnvironmentConfig(args);
});

const rawEnvironmentPatchCommit = Query.fn((input: EnvironmentPatch) =>
  Railway.environmentPatchCommit(input),
);

/**
 * Merge `patch` into an environment's config and advance the environment
 * write sequence so concurrent {@link readEnvironmentConfig} reads see the
 * updated document. `skipDeploys` commits without starting a deploy. Wrap a
 * read-modify-commit in `withEnvironmentConfigLock`.
 */
export const environmentPatchCommit = (input: EnvironmentPatch) =>
  Effect.serviceOption(RailwayClientState).pipe(
    Effect.flatMap((state) =>
      rawEnvironmentPatchCommit(input).pipe(
        Effect.ensuring(
          Option.isSome(state) ? state.value.bumpEnvWriteSeq(input.environmentId) : Effect.void,
        ),
      ),
    ),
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

const BATCH_PAGE = 50;

const wholeConnection = <A, E, R>(
  page: ReadonlyArray<A> | null | undefined,
  all: Effect.Effect<ReadonlyArray<A>, E, R>,
): Effect.Effect<ReadonlyArray<A>, E, R> =>
  page == null ? Effect.succeed([]) : page.length < BATCH_PAGE ? Effect.succeed(page) : all;

// Soft-deleted environments can fail the combined volumeInstances/serviceInstances
// selection while a separate deletedAt query still succeeds; skip the fallback on
// definitive missing, auth, rate-limit, or transport failures so we do not query twice.
const readsAgainSeparately = <E extends { readonly _tag: string }>(error: E) =>
  error._tag !== "RailwayNotFound" &&
  error._tag !== "RailwayForbidden" &&
  error._tag !== "RailwayUnauthenticated" &&
  error._tag !== "RailwayRateLimited" &&
  error._tag !== "GraphQLTransportError" &&
  error._tag !== "GraphQLPaginationError" &&
  error._tag !== "GqlError";

const liveEnvironmentVolumes = <Mapped>(
  environmentId: string,
  projectId: string,
  select: (volume: Query<VolumeInstance>) => Mapped,
) =>
  collect(
    Railway.environment({ id: environmentId, projectId })
      .volumeInstances({ first: BATCH_PAGE })
      .pipe(Query.map(select)),
  );

const liveEnvironmentServiceInstances = <Mapped>(
  environmentId: string,
  projectId: string,
  select: (instance: Query<ServiceInstance>) => Mapped,
) =>
  collect(
    Railway.environment({ id: environmentId, projectId })
      .serviceInstances({ first: BATCH_PAGE })
      .pipe(Query.map(select)),
  );

type MappedItem<Mapped> = UnwrapOpaqueScalar<OpaqueMapped<UnwrapPlan<Mapped>>>;

type InstancesPage<Mapped> = (id: string) => Effect.Effect<
  {
    readonly deletedAt: string | null;
    readonly instances: ReadonlyArray<MappedItem<Mapped>> | null;
  },
  QueryError<RailwayNotFound | RailwayGlobalError>,
  GqlTransport
>;

const instancesUnlessDeleted = <A, E1 extends { readonly _tag: string }, R1, E2, R2>(
  environmentId: string,
  projectId: string,
  page: Effect.Effect<
    { readonly deletedAt: string | null; readonly instances: ReadonlyArray<A> | null },
    E1,
    R1
  >,
  all: Effect.Effect<ReadonlyArray<A>, E2, R2>,
) =>
  Effect.gen(function* () {
    const read = yield* page.pipe(
      Effect.catchIf(readsAgainSeparately, () =>
        environmentDeleted(environmentId, projectId).pipe(
          Effect.map(({ deletedAt }) => ({ deletedAt, instances: undefined })),
        ),
      ),
    );
    if (read.deletedAt !== null) return [];
    return yield* read.instances === undefined ? all : wholeConnection(read.instances, all);
  });

/** Volumes are read through their environment so access checks remain scoped. */
export const environmentVolumes = <Mapped>(
  environmentId: string,
  projectId: string,
  select: (volume: Query<VolumeInstance>) => Mapped,
) => {
  // Query.fn cannot unwrap a plan whose nested query maps a generic select callback.
  const readPage = Query.fn((id: string) => {
    const environment = Railway.environment({ id, projectId });
    return {
      deletedAt: environment.deletedAt,
      instances: environment.volumeInstances({ first: BATCH_PAGE }).pipe(Query.map(select)),
    };
  }) as unknown as InstancesPage<Mapped>;
  return instancesUnlessDeleted(
    environmentId,
    projectId,
    readPage(environmentId),
    liveEnvironmentVolumes(environmentId, projectId, select),
  );
};

/** Enumerate existing service instances without probing absent service/environment pairs. */
export const environmentServiceInstances = <Mapped>(
  environmentId: string,
  projectId: string,
  select: (instance: Query<ServiceInstance>) => Mapped,
) => {
  // Query.fn cannot unwrap a plan whose nested query maps a generic select callback.
  const readPage = Query.fn((id: string) => {
    const environment = Railway.environment({ id, projectId });
    return {
      deletedAt: environment.deletedAt,
      instances: environment.serviceInstances({ first: BATCH_PAGE }).pipe(Query.map(select)),
    };
  }) as unknown as InstancesPage<Mapped>;
  return instancesUnlessDeleted(
    environmentId,
    projectId,
    readPage(environmentId),
    liveEnvironmentServiceInstances(environmentId, projectId, select),
  );
};

/** A delete remains pending until its read path confirms absence. */
export class ResourceDeletionPending extends Data.TaggedError("Railway.ResourceDeletionPending")<{
  resourceType: string;
  resourceId: string;
}> {
  override get message(): string {
    return `Railway still lists ${this.resourceType} ${this.resourceId} after waiting for it to be deleted.`;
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
