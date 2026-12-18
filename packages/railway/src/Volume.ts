import { Query, type UnwrapPlan } from "@distilled.cloud/core/query";
import {
  Railway,
  type VolumeCreateInput,
  type VolumeInstance,
  type VolumeState,
} from "@distilled.cloud/railway";
import { Unowned, stripUnowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import {
  deleteVolumeInstance,
  environmentVolumes,
  guardForkVolumeRename,
  volumeSharedWithOtherEnvironments,
  waitUntilDeleted,
} from "./GraphQL.ts";
import { createRailwayName, matchesAlchemyPhysicalName } from "./Metadata.ts";
import { MultipleVolumes } from "./MountVolume.ts";
import { ownedProjects, type Project } from "./Project.ts";
import type { Providers } from "./Providers.ts";
import { waitOutVolumeCreateThrottle } from "./transient.ts";

const volumeFields = <E>(instance: Query<VolumeInstance, E>) => ({
  id: instance.id,
  volumeId: instance.volumeId,
  environmentId: instance.environmentId,
  serviceId: instance.serviceId,
  deletedAt: instance.deletedAt,
  isPendingDeletion: instance.isPendingDeletion,
  state: instance.state,
  mountPath: instance.mountPath,
  volume: {
    id: instance.volume.id,
    name: instance.volume.name,
    projectId: instance.volume.projectId,
  },
  region: instance.region,
  sizeMB: instance.sizeMB,
  createdAt: instance.createdAt,
});
type CloudInstance = UnwrapPlan<ReturnType<typeof volumeFields>>;

/**
 * A resource-valued prop: the resource itself, or an Effect that produces
 * it (so `yield* Project(...)` and `Project(...)` both type-check).
 */
type Ref<T> = T | Effect.Effect<T, never, Providers>;

/**
 * Environment identity a Volume is deployed into. Accepts a
 * `Railway.Project` (its primary environment), a `Railway.Environment`,
 * or an `{ environmentId }` stub.
 */
export type VolumeEnvironment = { readonly environmentId: string };

/**
 * Service identity a Volume can attach to at create time. Accepts a
 * `Railway.Service` or a `{ serviceId }` stub. Subsequent attach is
 * `MountVolume` — omit `service` to leave the volume disconnected.
 */
export type VolumeService = { readonly serviceId: string };

export interface VolumeProps {
  /**
   * ID of an existing volume to adopt, e.g. one created in the Railway
   * dashboard. The ID is consent to take the volume over: the first deploy
   * adopts it without `--adopt`, keeping its ID, data and existing name
   * (unless {@link name} is also set), and converges `mountPath` and
   * `service` in place. An ID that does not exist in this project and
   * environment fails with `Railway.AdoptedVolumeNotFound` rather than
   * creating a new volume.
   *
   * While `volumeId` is set it pins the volume: a `project`, `environment`
   * or `region` that differs from the adopted volume's fails the plan with
   * `Railway.AdoptedVolumeMismatch` instead of replacing it. Changing
   * `volumeId` once a volume is tracked fails with `Railway.VolumeIdChanged`
   * rather than swapping volumes, which would delete the tracked one. To
   * adopt another volume as well, declare a second `Railway.Volume` for it;
   * renaming or removing this one deletes the volume it tracks. If a
   * replacement from an earlier deploy is still pending, pinning the volume
   * it replaces fails with `Railway.PinnedVolumeReplacement` instead of
   * letting it be deleted.
   *
   * Destroying the stack deletes the adopted volume and its data in every
   * environment: Railway's API deletes a whole volume (`volumeDelete`) and
   * has no call that removes only one environment's instance. An adopted
   * volume keeps its foreign name, so `alchemy nuke` (which lists volumes
   * by Alchemy's generated names) does not see it.
   */
  volumeId?: string;
  /**
   * Volume name. Unique per project. If omitted, a unique name is
   * generated from the stack, stage and logical ID. Changing it renames
   * the volume in place via `volumeUpdate`; the volume, its instance and
   * its data are kept. Removing it later keeps the current name.
   */
  name?: string;
  /**
   * Parent Railway Project. Changing it replaces the Volume.
   */
  project: Ref<Project>;
  /**
   * Environment to deploy the volume instance into. Accepts a
   * `Railway.Project` (primary environment), a `Railway.Environment`, or
   * `{ environmentId }`. Defaults to the project's primary environment.
   * Changing it replaces the Volume.
   */
  environment?: Ref<VolumeEnvironment>;
  /**
   * Path in the container to mount the volume. Updates in place via
   * `volumeInstanceUpdate`.
   */
  mountPath: string;
  /**
   * Region for the volume instance (`us-west2`, `us-east4`, …). If
   * omitted, Railway picks the default. Changing it replaces the Volume.
   */
  region?: string;
  /**
   * Service to attach the volume to. If omitted, the volume is
   * disconnected — attach later with MountVolume. Accepts a
   * `Railway.Service` or `{ serviceId }`. Updating it attaches or moves
   * the volume in place.
   */
  service?: Ref<VolumeService>;
  /**
   * Requested provisioned size in megabytes (Railway IaC parity).
   *
   * The public GraphQL `VolumeCreateInput` has no `size`/`sizeMB` field,
   * and `VolumeInstanceUpdateInput` cannot grow a volume — growing is
   * Pro-dashboard-only. Alchemy records this prop and reports the cloud
   * plan default on the observed `sizeMB` attribute. Changing it does
   * not call an API.
   */
  sizeMB?: number;
}

export type Volume = Resource<
  "Railway.Volume",
  VolumeProps,
  {
    /** Railway volume id. */
    volumeId: string;
    /** Volume instance id in the target environment. */
    volumeInstanceId: string;
    /** Physical volume name (unique per project). */
    name: string;
    /** Parent Railway project id. */
    projectId: string;
    /** Environment the instance is deployed in. */
    environmentId: string;
    /** Mount path in the container. */
    mountPath: string;
    /** Region the instance lives in, if Railway reported one. */
    region: string | undefined;
    /** Attached service id, if any. */
    serviceId: string | undefined;
    /** Observed instance state (`READY`, `UPDATING`, …). */
    state: VolumeState | undefined;
    /**
     * Observed provisioned size in MB. Railway picks this from the
     * workspace plan; the public create/update APIs cannot set it.
     */
    sizeMB: number;
    /** RFC3339 creation timestamp. */
    createdAt: string;
  },
  never,
  Providers,
  VolumeLookup
>;

/**
 * Props for {@link Volume.lookup}: find a volume this stack
 * doesn't manage by its project, environment and id.
 */
export interface VolumeLookup {
  /** Railway project id. */
  projectId: string;
  /** Railway environment id. */
  environmentId: string;
  /** Railway volume id. */
  volumeId: string;
}

const resolveVolumeProps = (
  props: VolumeProps | Effect.Effect<VolumeProps, never, Providers>,
): Effect.Effect<VolumeProps, never, Providers> =>
  Effect.gen(function* () {
    const resolved = Effect.isEffect(props) ? yield* props : props;
    if (globalThis.__ALCHEMY_RUNTIME__) return resolved;
    const project = Effect.isEffect(resolved.project)
      ? yield* resolved.project as Effect.Effect<Project, never, Providers>
      : resolved.project;
    const environment =
      resolved.environment === undefined
        ? undefined
        : Effect.isEffect(resolved.environment)
          ? yield* resolved.environment as Effect.Effect<VolumeEnvironment, never, Providers>
          : resolved.environment;
    const service =
      resolved.service === undefined
        ? undefined
        : Effect.isEffect(resolved.service)
          ? yield* resolved.service as Effect.Effect<VolumeService, never, Providers>
          : resolved.service;
    return { ...resolved, project, environment, service };
  });

const VolumeResource = Resource<Volume>("Railway.Volume");

/**
 * A Railway.Volume is block disk in a Project. Create it disconnected
 * (no `service`) and attach later with `MountVolume`, or pass `service`
 * to attach at create time.
 *
 * Railway has no labels. Ownership is stamped into the volume name via
 * `createPhysicalName`. `name` and `mountPath` update in place. Changing
 * `project`, `environment`, or `region` replaces the Volume.
 *
 * @see https://docs.railway.com/guides/volumes
 * @see https://docs.railway.com/integrations/api/manage-volumes
 *
 * ### Create a Volume
 * Pass a Project and a mount path. Alchemy generates a unique name.
 * The volume is disconnected until you attach a Service.
 *
 * **Example:** Disconnected volume
 * ```typescript
 * const site = yield* Railway.Project("Site");
 * const data = yield* Railway.Volume("Data", {
 *   project: site,
 *   mountPath: "/data",
 * });
 * ```
 *
 * :::caution[Changing `project` replaces the Volume]
 * The Volume is created in the new Project. The old Volume is deleted.
 * :::
 *
 * :::note
 * Prefer omitting `name` in tests and CI so names stay unique and
 * reclaimable.
 * :::
 *
 * ### A stable name
 * Pass `name` when you want a stable volume name. Changing it later
 * renames the volume in place. The volume ID, its instance and its data
 * are kept.
 *
 * **Example:** Explicit name
 * ```typescript
 * const data = yield* Railway.Volume("Data", {
 *   project: site,
 *   name: "uploads",
 *   mountPath: "/data",
 * });
 * ```
 *
 * ### Mount path
 * `mountPath` is the path in the container. Updating it is in place.
 *
 * **Example:** Update the mount path
 * ```typescript
 * const data = yield* Railway.Volume("Data", {
 *   project: site,
 *   mountPath: "/app/data",
 * });
 * ```
 *
 * ### Environment
 * Defaults to the Project's primary environment. Pass a
 * `Railway.Environment` (or `{ environmentId }`) to target another one.
 *
 * **Example:** Extra environment
 * ```typescript
 * const staging = yield* Railway.Environment("Staging", { project: site });
 * const data = yield* Railway.Volume("StagingData", {
 *   project: site,
 *   environment: staging,
 *   mountPath: "/data",
 * });
 * ```
 *
 * :::caution[Changing `environment` replaces the Volume]
 * The Volume is created in the new environment. The old Volume is deleted.
 * :::
 *
 * ### Region
 * Omit `region` to use Railway's default. Changing it replaces the Volume.
 *
 * **Example:** Pin a region
 * ```typescript
 * const data = yield* Railway.Volume("Data", {
 *   project: site,
 *   mountPath: "/data",
 *   region: "us-west2",
 * });
 * ```
 *
 * :::caution[Changing `region` replaces the Volume]
 * Volumes cannot move region. A new Volume is created, then the old one
 * is deleted.
 * :::
 *
 * ### Size
 * `sizeMB` on attributes is the observed plan default. Railway's public
 * `VolumeCreateInput` has no size field; growing is Pro-dashboard-only.
 * Passing `sizeMB` on props is IaC-parity documentation — it is not
 * applied.
 *
 * **Example:** Observed size
 * ```typescript
 * const data = yield* Railway.Volume("Data", {
 *   project: site,
 *   mountPath: "/data",
 * });
 * // data.sizeMB is the plan default (e.g. 5120 on Hobby)
 * ```
 *
 * ### Attach to a Service
 * Pass `service` to attach at create time. Omit it and attach later with
 * `MountVolume`. One volume per service.
 *
 * **Example:** Create-time attach
 * ```typescript
 * const api = yield* Railway.Service("Api", {
 *   project: site,
 *   image: "hashicorp/http-echo",
 * });
 * const data = yield* Railway.Volume("Data", {
 *   project: site,
 *   mountPath: "/data",
 *   service: api,
 * });
 * ```
 *
 * :::caution[One volume per service]
 * A second volume on the same Service fails with
 * `Railway.MultipleVolumes`. Railway does not give each replica its
 * own disk.
 * :::
 *
 * ### Backups
 * Snapshot a mounted volume with {@link VolumeBackup}. Railway only
 * backups attached volumes. Restore is destructive — see
 * `restoreVolumeBackup`.
 *
 * **Example:** Manual snapshot
 * ```typescript
 * const snap = yield* Railway.VolumeBackup("Nightly", { volume: data });
 * ```
 *
 * ### Module-scope declarations
 * Declare the Project once. Pass it into every child. Resource-valued
 * props accept the resource or an Effect producing it.
 *
 * **Example:** Module-scope Volume
 * ```typescript
 * // src/data.ts
 * import * as Railway from "@alchemy.run/railway";
 *
 * export const Site = Railway.Project("Site");
 * export const Data = Railway.Volume("Data", {
 *   project: Site,
 *   mountPath: "/data",
 * });
 * ```
 *
 * ### Adopting an existing volume
 * Pass `volumeId` to take over a volume created in the Railway dashboard or
 * by another tool. The first deploy adopts it in place, keeping its ID, data
 * and existing name (unless `name` is also passed), and converges `mountPath`
 * and `service`.
 *
 * **Example:** Adopt a dashboard volume by ID
 * ```typescript
 * const data = yield* Railway.Volume("Data", {
 *   project: site,
 *   volumeId: "c9d0e1f2-…",
 *   mountPath: "/data",
 * });
 * ```
 *
 * :::caution[Destroying deletes the adopted volume]
 * Railway can only delete a whole volume, so destroying the stack deletes
 * it and its data in every environment. While `volumeId` is set, changing
 * `project`, `environment` or `region` fails with
 * `Railway.AdoptedVolumeMismatch` instead of replacing the volume.
 * :::
 *
 * ### Looking up an existing volume
 * `Volume.lookup` references a volume Alchemy doesn't manage (created in
 * the Railway dashboard or by another stack). It is read during
 * plan/deploy, never created, updated or deleted.
 *
 * **Example:** Reference an existing volume
 * ```typescript
 * const data = Railway.Volume.lookup({
 *   projectId: "a1b2c3d4-…",
 *   environmentId: "e5f6a7b8-…",
 *   volumeId: "c9d0e1f2-…",
 * });
 * ```
 *
 * @resource
 * @product Volume
 */
export const Volume: typeof VolumeResource = Object.assign(
  (id: string, props: VolumeProps | Effect.Effect<VolumeProps, never, Providers>) =>
    VolumeResource(id, resolveVolumeProps(props)),
  VolumeResource,
);

export class VolumeNotCreated extends Data.TaggedError("Railway.VolumeNotCreated")<{
  resourceName: string;
  projectId: string;
}> {}

export class AdoptedVolumeNotFound extends Data.TaggedError("Railway.AdoptedVolumeNotFound")<{
  readonly volumeId: string;
  readonly projectId: string;
  readonly environmentId: string;
}> {
  override get message() {
    return `Railway volume '${this.volumeId}' does not exist in environment ${this.environmentId} of project ${this.projectId}.`;
  }
}

export class AdoptedVolumeMismatch extends Data.TaggedError("Railway.AdoptedVolumeMismatch")<{
  readonly volumeId: string;
  readonly property: "project" | "environment" | "region";
  readonly observed: string | undefined;
  readonly desired: string;
}> {
  override get message() {
    return `Railway volume '${this.volumeId}' is pinned by volumeId and its ${this.property} is ${this.observed ?? "unset"}, not ${this.desired}. A volume cannot move: set ${this.property} to match it, or leave ${this.property} out.`;
  }
}

export class VolumeIdChanged extends Data.TaggedError("Railway.VolumeIdChanged")<{
  readonly tracked: string;
  readonly desired: string;
}> {
  override get message() {
    return `Railway.Volume tracks volume '${this.tracked}', but volumeId is now '${this.desired}'. Swapping volumes would delete the tracked one; set volumeId back. To adopt '${this.desired}' as well, declare a second Railway.Volume for it (renaming or removing this one deletes '${this.tracked}').`;
  }
}

export class PinnedVolumeReplacement extends Data.TaggedError("Railway.PinnedVolumeReplacement")<{
  readonly volumeId: string;
}> {
  override get message() {
    return `A replacement of Railway volume '${this.volumeId}' is still pending from an earlier deploy, and finishing it would delete the volume volumeId pins. Remove volumeId to let the replacement finish with a new volume.`;
  }
}

export class VolumeProjectRequired extends Data.TaggedError("Railway.VolumeProjectRequired")<{
  message: string;
}> {}

export class VolumeEnvironmentRequired extends Data.TaggedError(
  "Railway.VolumeEnvironmentRequired",
)<{ message: string }> {}

class VolumePending extends Data.TaggedError("Railway.VolumePending")<{
  volumeId: string;
  state: string;
}> {}

const projectIdOf = (value: unknown): string | undefined => {
  if (value === null || typeof value !== "object") return undefined;
  const rec = value as { projectId?: unknown };
  return typeof rec.projectId === "string" && rec.projectId.length > 0 ? rec.projectId : undefined;
};

const environmentIdOf = (value: unknown): string | undefined => {
  if (value === null || typeof value !== "object") return undefined;
  const rec = value as { environmentId?: unknown };
  return typeof rec.environmentId === "string" && rec.environmentId.length > 0
    ? rec.environmentId
    : undefined;
};

const serviceIdOf = (value: unknown): string | undefined => {
  if (value === null || typeof value !== "object") return undefined;
  const rec = value as { serviceId?: unknown };
  return typeof rec.serviceId === "string" && rec.serviceId.length > 0 ? rec.serviceId : undefined;
};

const goneState = (state: VolumeState | null | undefined) =>
  state === "DELETED" || state === "DELETING";

const transientState = (state: VolumeState | null | undefined) =>
  state === "UPDATING" ||
  state === "MIGRATING" ||
  state === "MIGRATION_PENDING" ||
  state === "RESTORING";

const isDeletedAt = (value: string | null | undefined) =>
  typeof value === "string" && value.length > 0;

const isGone = (instance: CloudInstance | undefined) =>
  instance === undefined || isDeletedAt(instance.deletedAt) || goneState(instance.state);

const toAttrs = (instance: CloudInstance, fallback?: { name?: string }): Volume["Attributes"] => ({
  volumeId: instance.volumeId || instance.volume.id,
  volumeInstanceId: instance.id,
  name: instance.volume.name || fallback?.name || "",
  projectId: instance.volume.projectId,
  environmentId: instance.environmentId,
  mountPath: instance.mountPath,
  region: instance.region ?? undefined,
  serviceId: instance.serviceId ?? undefined,
  state: instance.state ?? undefined,
  sizeMB: instance.sizeMB,
  createdAt: instance.createdAt,
});

const resolveName = (id: string, name: string | undefined, existing?: string, project?: unknown) =>
  Effect.gen(function* () {
    if (name !== undefined) return name;
    if (existing !== undefined) return existing;
    return yield* createRailwayName(id, project);
  });

const readVolumeInstance = Query.fn((id: string) => volumeFields(Railway.volumeInstance({ id })));

const getByInstanceId = (volumeInstanceId: string) =>
  readVolumeInstance(volumeInstanceId).pipe(
    Effect.map((instance): CloudInstance | undefined => (isGone(instance) ? undefined : instance)),
    Effect.catchTag("RailwayNotFound", () => Effect.undefined),
  );

const listVolumeInstances = (environmentId: string, projectId: string) =>
  environmentVolumes(environmentId, projectId, volumeFields).pipe(
    Effect.map((instances) => instances.filter((node) => !isGone(node))),
    Effect.catchTag("RailwayNotFound", () => Effect.succeed([] as CloudInstance[])),
  );

/** Volumes currently attached to a service instance. Used by Service reconcile. */
export const listServiceVolumes = (environmentId: string, projectId: string, serviceId: string) =>
  listVolumeInstances(environmentId, projectId).pipe(
    Effect.map((rows) => rows.filter((row) => (row.serviceId ?? undefined) === serviceId)),
  );

const findInEnvironment = (
  environmentId: string,
  projectId: string,
  match: (instance: CloudInstance) => boolean,
) =>
  listVolumeInstances(environmentId, projectId).pipe(
    Effect.map((instances) => instances.find(match)),
  );

const volumeInstanceUpdate = Query.fn((args: Parameters<typeof Railway.volumeInstanceUpdate>[0]) =>
  Railway.volumeInstanceUpdate(args),
);

const volumeAttachSlots = new Map<string, Semaphore.Semaphore>();

const withVolumeAttachLock = <A, E, R>(
  serviceId: string | undefined,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> => {
  if (serviceId === undefined) return effect;
  let slot = volumeAttachSlots.get(serviceId);
  if (slot === undefined) {
    slot = Semaphore.makeUnsafe(1);
    volumeAttachSlots.set(serviceId, slot);
  }
  return Semaphore.withPermits(slot, 1)(effect);
};

const assertAttachTarget = Effect.fn(function* (input: {
  name: string;
  environmentId: string;
  projectId: string;
  serviceId: string;
  volumeId?: string;
}) {
  const others = (yield* listVolumeInstances(input.environmentId, input.projectId)).filter(
    (row) => {
      if ((row.serviceId ?? undefined) !== input.serviceId) return false;
      if (input.volumeId !== undefined && row.volumeId === input.volumeId) {
        return false;
      }
      return true;
    },
  );
  if (others.length > 0) {
    return yield* new MultipleVolumes({
      resourceName: input.name,
      paths: others.map((row) => row.mountPath),
      volumeIds: others.map((row) => row.volumeId),
    });
  }
});

const liveEnvironments = (projectId: string) =>
  Query.items(
    Railway.environments({ projectId, first: 50 }).pipe(
      Query.map((env) => ({ id: env.id, deletedAt: env.deletedAt })),
    ),
  );

const _listEnvironmentIds = (project: { projectId: string; environmentId: string }) =>
  liveEnvironments(project.projectId).pipe(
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

const waitUntilSynced = (
  volumeInstanceId: string,
  volumeId: string,
  desired: { mountPath?: string; serviceId?: string },
) =>
  getByInstanceId(volumeInstanceId).pipe(
    Effect.flatMap((instance) => {
      const mountPending =
        desired.mountPath !== undefined && instance?.mountPath !== desired.mountPath;
      const servicePending =
        desired.serviceId !== undefined && (instance?.serviceId ?? undefined) !== desired.serviceId;
      if (
        instance === undefined ||
        transientState(instance.state) ||
        mountPending ||
        servicePending
      ) {
        return Effect.fail(new VolumePending({ volumeId, state: instance?.state ?? "creating" }));
      }
      return Effect.succeed(instance);
    }),
    Effect.retry({
      while: (e) => e._tag === "Railway.VolumePending",
      // A new environment creates many volumes, which sync slowly.
      times: 18,
      schedule: Schedule.spaced("5 seconds"),
    }),
    Effect.catchTag("Railway.VolumePending", () => getByInstanceId(volumeInstanceId)),
  );

const waitForInstance = (environmentId: string, projectId: string, volumeId: string) =>
  findInEnvironment(environmentId, projectId, (instance) => instance.volumeId === volumeId).pipe(
    Effect.flatMap((instance) => {
      if (instance === undefined || transientState(instance.state)) {
        return Effect.fail(new VolumePending({ volumeId, state: instance?.state ?? "creating" }));
      }
      return Effect.succeed(instance);
    }),
    Effect.retry({
      while: (e) => e._tag === "Railway.VolumePending",
      // A new environment creates many volumes, which sync slowly.
      times: 18,
      schedule: Schedule.spaced("5 seconds"),
    }),
    Effect.catchTag("Railway.VolumePending", () =>
      findInEnvironment(environmentId, projectId, (instance) => instance.volumeId === volumeId),
    ),
  );

/**
 * Attach a volume instance to a service and wait until Railway reports
 * the mount path and service id. Used by Service/Function reconcile
 * (`MountVolume`); uploading a build before the attach is READY is
 * how `railway up` deploys land FAILED.
 */
export const attachVolumeToService = Effect.fn(function* (input: {
  environmentId: string;
  projectId: string;
  serviceId: string;
  volumeId: string;
  mountPath: string;
}) {
  if (input.volumeId.length === 0) return;
  const observed = yield* findInEnvironment(
    input.environmentId,
    input.projectId,
    (instance) => instance.volumeId === input.volumeId,
  );
  const already =
    observed !== undefined &&
    (observed.serviceId ?? undefined) === input.serviceId &&
    observed.mountPath === input.mountPath &&
    !transientState(observed.state);
  if (!already) {
    yield* volumeInstanceUpdate({
      volumeId: input.volumeId,
      environmentId: input.environmentId,
      input: { serviceId: input.serviceId, mountPath: input.mountPath },
    }).pipe(Effect.catchTag("RailwayNotFound", () => Effect.void));
  }
  const instance =
    observed ?? (yield* waitForInstance(input.environmentId, input.projectId, input.volumeId));
  if (instance === undefined) return;
  yield* waitUntilSynced(instance.id, input.volumeId, {
    mountPath: input.mountPath,
    serviceId: input.serviceId,
  });
});

const waitUntilGone = (input: {
  volumeInstanceId?: string;
  volumeId: string;
  environmentId: string;
  projectId: string;
}) => {
  const check =
    input.volumeInstanceId !== undefined && input.volumeInstanceId.length > 0
      ? getByInstanceId(input.volumeInstanceId).pipe(
          Effect.map((instance) => instance === undefined),
        )
      : findInEnvironment(
          input.environmentId,
          input.projectId,
          (instance) => instance.volumeId === input.volumeId,
        ).pipe(Effect.map((instance) => instance === undefined));
  return waitUntilDeleted("Volume", input.volumeId, check);
};

const stampName = Query.fn((volumeId: string, name: string) => ({
  id: Railway.volumeUpdate({ volumeId, input: { name } }).id,
}));

const createVolume = Query.fn((input: VolumeCreateInput) => {
  const volume = Railway.volumeCreate({ input });
  return { id: volume.id, name: volume.name };
});
const volumeCreate = (input: VolumeCreateInput) => waitOutVolumeCreateThrottle(createVolume(input));

const volumeDelete = Query.fn((volumeId: string) => Railway.volumeDelete({ volumeId }));

/**
 * Observe a Volume from its last known attributes or its props. `lookup`
 * passes the ids it was given as a partial `output`, as a refresh would.
 */
const readVolumeAttributes = Effect.fn(function* ({
  id,
  olds,
  output,
  previous,
}: {
  id: string;
  olds?: VolumeProps;
  output?: Partial<Volume["Attributes"]>;
  previous?: Volume["Attributes"];
}) {
  const projectId =
    output?.projectId ?? (olds !== undefined ? projectIdOf(olds.project) : undefined);
  const environmentId =
    output?.environmentId ??
    (olds !== undefined
      ? (environmentIdOf(olds.environment) ?? environmentIdOf(olds.project))
      : undefined);

  // A volume named by `volumeId` is adopted on purpose: the ID is the consent.
  // `diff` never replaces while `volumeId` is set, but a replacement left
  // pending by an earlier deploy resumes regardless. If the pin names the
  // generation being replaced, creating a new one would get it deleted, so
  // refuse instead.
  if (
    output === undefined &&
    olds?.volumeId !== undefined &&
    olds.volumeId === previous?.volumeId
  ) {
    return yield* new PinnedVolumeReplacement({ volumeId: olds.volumeId });
  }
  const adopting = output === undefined && olds?.volumeId !== undefined;
  if (adopting) {
    if (projectId === undefined || environmentId === undefined) return undefined;
    const adopted = yield* findInEnvironment(
      environmentId,
      projectId,
      (instance) => instance.volumeId === olds.volumeId,
    );
    if (adopted === undefined) {
      return yield* new AdoptedVolumeNotFound({
        volumeId: olds.volumeId!,
        projectId,
        environmentId,
      });
    }
    const attrs = toAttrs(adopted);
    // `diff` only sees a tracked volume, so a first adoption whose props
    // resolved late is checked here, before anything is written.
    if (olds.region !== undefined && olds.region !== attrs.region) {
      return yield* new AdoptedVolumeMismatch({
        volumeId: olds.volumeId!,
        property: "region",
        observed: attrs.region,
        desired: olds.region,
      });
    }
    return attrs;
  }

  const name = yield* resolveName(id, olds?.name, output?.name, olds?.project);

  const byInstance =
    output?.volumeInstanceId !== undefined && output.volumeInstanceId.length > 0
      ? yield* getByInstanceId(output.volumeInstanceId)
      : undefined;
  const found =
    byInstance ??
    (projectId !== undefined && environmentId !== undefined
      ? ((output?.volumeId !== undefined
          ? yield* findInEnvironment(
              environmentId,
              projectId,
              (instance) => instance.volumeId === output.volumeId,
            )
          : undefined) ??
        (yield* findInEnvironment(
          environmentId,
          projectId,
          (instance) => instance.volume.name === name,
        )))
      : undefined);
  if (found === undefined) return undefined;
  const attrs = toAttrs(found, { name });
  if (output !== undefined) return attrs;
  return matchesAlchemyPhysicalName(found.volume.name) ? attrs : Unowned(attrs);
});

export const VolumeProvider = () =>
  Provider.succeed(Volume, {
    stables: ["volumeId", "volumeInstanceId", "projectId", "environmentId", "createdAt"],
    nuke: { dependsOn: ["Railway.Project"] },

    diff: Effect.fn(function* ({ news, output }) {
      if (news === undefined || output === undefined) return undefined;
      // Checked before the resolved guard: an unresolved neighbouring prop
      // must not let a volumeId change through as an update.
      const pinned =
        Predicate.hasProperty(news, "volumeId") && Predicate.isString(news.volumeId)
          ? news.volumeId
          : undefined;
      if (pinned !== undefined && output.volumeId !== undefined && pinned !== output.volumeId) {
        return yield* new VolumeIdChanged({ tracked: output.volumeId, desired: pinned });
      }
      if (!isResolved(news)) return undefined;
      const nextProject = projectIdOf(news.project);
      const nextEnv = environmentIdOf(news.environment);
      const moved =
        nextProject !== undefined && nextProject !== output.projectId
          ? { property: "project" as const, observed: output.projectId, desired: nextProject }
          : nextEnv !== undefined && nextEnv !== output.environmentId
            ? { property: "environment" as const, observed: output.environmentId, desired: nextEnv }
            : news.region !== undefined && news.region !== output.region
              ? { property: "region" as const, observed: output.region, desired: news.region }
              : undefined;
      if (moved === undefined) return undefined;
      // A pinned volume can't move, and replacing it would delete the volume
      // the user pinned.
      if (news.volumeId !== undefined) {
        return yield* new AdoptedVolumeMismatch({ volumeId: news.volumeId, ...moved });
      }
      return { action: "replace" as const };
    }),

    lookup: ({ projectId, environmentId, volumeId }) =>
      // The ids find it; an empty name only stops `read` deriving a physical
      // name, which needs a deploy's resource context. Railway answers an id
      // it doesn't know with Not Authorized, so that is a miss too.
      readVolumeAttributes({
        id: volumeId,
        output: { projectId, environmentId, volumeId, name: "" },
      }).pipe(
        Effect.map((attrs) => (attrs === undefined ? undefined : stripUnowned(attrs))),
        Effect.catchTag("RailwayForbidden", () => Effect.undefined),
      ),

    read: readVolumeAttributes,

    list: Effect.fn(function* () {
      const projects = yield* ownedProjects();
      const rows = yield* Effect.forEach(projects, (project) =>
        liveEnvironments(project.projectId).pipe(
          Stream.filter((env) => env.deletedAt == null),
          Stream.runCollect,
          Effect.flatMap((environments) =>
            Effect.forEach(environments, (env) => listVolumeInstances(env.id, project.projectId)),
          ),
          Effect.map((rows) =>
            rows
              .flat()
              .filter((instance) => matchesAlchemyPhysicalName(instance.volume.name))
              .map((instance) => toAttrs(instance)),
          ),
          Effect.catchTag("RailwayNotFound", () => Effect.succeed([] as Volume["Attributes"][])),
        ),
      );
      const seen = new Set<string>();
      const unique: Volume["Attributes"][] = [];
      for (const row of rows.flat()) {
        if (seen.has(row.volumeId)) continue;
        seen.add(row.volumeId);
        unique.push(row);
      }
      return unique;
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const props = news ?? ({} as VolumeProps);
      const projectId = projectIdOf(props.project) ?? output?.projectId;
      if (projectId === undefined) {
        return yield* new VolumeProjectRequired({
          message: "Volume requires a resolved Railway.Project",
        });
      }
      const environmentId =
        environmentIdOf(props.environment) ??
        environmentIdOf(props.project) ??
        output?.environmentId;
      if (environmentId === undefined) {
        return yield* new VolumeEnvironmentRequired({
          message:
            "Volume requires a Railway environment (pass environment or a Project with environmentId)",
        });
      }
      const name = yield* resolveName(id, props.name, output?.name, props.project);
      const desiredServiceId = props.service !== undefined ? serviceIdOf(props.service) : undefined;

      let current: CloudInstance | undefined =
        output?.volumeInstanceId !== undefined && output.volumeInstanceId.length > 0
          ? yield* getByInstanceId(output.volumeInstanceId)
          : undefined;
      if (current === undefined && output?.volumeId !== undefined) {
        current = yield* findInEnvironment(
          environmentId,
          projectId,
          (instance) => instance.volumeId === output.volumeId,
        );
      }
      if (current === undefined) {
        current = yield* findInEnvironment(
          environmentId,
          projectId,
          (instance) => instance.volume.name === name,
        );
      }

      current = yield* withVolumeAttachLock(
        desiredServiceId,
        Effect.gen(function* () {
          if (desiredServiceId !== undefined) {
            yield* assertAttachTarget({
              name,
              environmentId,
              projectId,
              serviceId: desiredServiceId,
              volumeId: current?.volumeId,
            });
          }

          if (current === undefined) {
            const created = yield* volumeCreate({
              projectId,
              environmentId,
              mountPath: props.mountPath,
              ...(props.region !== undefined ? { region: props.region } : {}),
              ...(desiredServiceId !== undefined ? { serviceId: desiredServiceId } : {}),
            }).pipe(
              Effect.catchTag("RailwayInternalError", (error) =>
                desiredServiceId === undefined
                  ? Effect.fail(error)
                  : assertAttachTarget({
                      name,
                      environmentId,
                      projectId,
                      serviceId: desiredServiceId,
                      volumeId: current?.volumeId,
                    }).pipe(Effect.flatMap(() => Effect.fail(error))),
              ),
            );
            if (created.name !== name) {
              yield* stampName(created.id, name);
            }
            current = yield* waitForInstance(environmentId, projectId, created.id);
          }

          if (current === undefined || isGone(current)) {
            return yield* new VolumeNotCreated({ resourceName: name, projectId });
          }

          if (current.volume.name !== name) {
            yield* guardForkVolumeRename({
              project: props.project,
              environmentId,
              volumeInstanceId: current.id,
              from: current.volume.name,
              to: name,
            });
            yield* stampName(current.volumeId, name);
            current =
              (yield* getByInstanceId(current.id)) ??
              (yield* findInEnvironment(
                environmentId,
                projectId,
                (instance) => instance.volumeId === current!.volumeId,
              )) ??
              current;
          }

          const mountChanged = current.mountPath !== props.mountPath;
          const observedServiceId = current.serviceId ?? undefined;
          const serviceChanged =
            desiredServiceId !== undefined && desiredServiceId !== observedServiceId;
          if (mountChanged || serviceChanged) {
            yield* volumeInstanceUpdate({
              volumeId: current.volumeId,
              environmentId,
              input: {
                ...(mountChanged ? { mountPath: props.mountPath } : {}),
                ...(serviceChanged ? { serviceId: desiredServiceId } : {}),
              },
            });
            current =
              (yield* waitUntilSynced(current.id, current.volumeId, {
                ...(mountChanged ? { mountPath: props.mountPath } : {}),
                ...(serviceChanged ? { serviceId: desiredServiceId } : {}),
              })) ?? current;
          }

          return current;
        }),
      );

      if (current === undefined || isGone(current)) {
        return yield* new VolumeNotCreated({ resourceName: name, projectId });
      }

      return toAttrs(current, { name });
    }),

    delete: Effect.fn(function* ({ output }) {
      const volumeId = output.volumeId;
      if (volumeId.length === 0) return;
      // A forked environment shares the volume with the environment it
      // copied: delete only this environment's instance, and the volume only
      // when no other environment holds one.
      const shared =
        output.volumeInstanceId.length > 0 &&
        output.environmentId.length > 0 &&
        (yield* volumeSharedWithOtherEnvironments(output.volumeInstanceId, output.environmentId));
      if (shared) {
        yield* deleteVolumeInstance(output.environmentId, volumeId);
      } else {
        yield* volumeDelete(volumeId).pipe(Effect.catchTag("RailwayNotFound", () => Effect.void));
      }
      yield* waitUntilGone({
        volumeInstanceId: output.volumeInstanceId,
        volumeId,
        environmentId: output.environmentId,
        projectId: output.projectId,
      });
    }),
  });
