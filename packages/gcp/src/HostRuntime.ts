import type * as cloudrun from "@distilled.cloud/gcp/run_v2";
import type { ResourceBinding } from "alchemy/Resource";
import { envString } from "alchemy/RuntimeContext";
import { Stack } from "alchemy/Stack";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import {
  type BoundVolume,
  defaultComputeServiceAccount,
  fnv1a64,
  deleteHostServiceAccount,
  ensureHostServiceAccount,
  hostServiceAccountEmail,
  hostServiceAccountId,
  serviceAccountUniqueId,
  type ServiceAgent,
  syncHostIam,
  type AppliedIamGrant,
  type GcpHostBinding,
  type GcpIamGrant,
} from "./Host.ts";

/**
 * Shared deploy-time plumbing for the GCP runtime hosts (`Run.Service`,
 * `Run.Job`, `Run.WorkerPool`, `CloudFunctions.Function`): runtime
 * identity, IAM sync, container env, and the generated bootstrap entry.
 *
 * NOT exported from `index.ts`.
 */

/** Attributes every GCP host records about its runtime identity. */
export interface HostIdentityAttrs {
  /** Runtime service account email. */
  serviceAccount: string | undefined;
  /**
   * Numeric unique ID of the runtime service account, the `sub` of the
   * Google ID tokens the host fetches. AWS bindings trust it to let the
   * host assume an IAM role without a key.
   */
  serviceAccountUniqueId: string | undefined;
  /** True when Alchemy minted the per-host runtime service account. */
  managedServiceAccount: boolean;
  /**
   * IAM roles bindings granted to the runtime service account, by target
   * resource. Used to revoke grants whose binding was removed.
   */
  iamGrants: AppliedIamGrant[];
}

/** True when `serviceAccount` is the account Alchemy mints for this host. */
export const isManagedServiceAccount = (options: {
  project: string;
  hostType: string;
  resourceName: string;
  serviceAccount: string | undefined;
}) =>
  (options.serviceAccount ?? "") ===
  hostServiceAccountEmail(
    options.project,
    hostServiceAccountId(options.hostType, options.resourceName),
  );

/**
 * Resolve the runtime identity for a host and converge its IAM.
 *
 * A user-supplied account is used as-is (grants are additive). Otherwise
 * an Effect-native host, a host with IAM bindings, or a host that was
 * already on a minted account gets its own minted account; a plain
 * image-only host with no bindings keeps the project's default Compute
 * account.
 *
 * The returned `cleanup` deletes an account minted by THIS call, for a
 * create that fails before the host exists.
 */
export const resolveHostIdentity = Effect.fn(function* (options: {
  project: string;
  hostType: string;
  resourceName: string;
  userServiceAccount: string | undefined;
  effectNative: boolean;
  bindings: readonly ResourceBinding<GcpHostBinding>[];
  output: Partial<HostIdentityAttrs> | undefined;
  /**
   * Grants the host's own provider needs, such as reading its secret env.
   * They don't decide whether Alchemy mints the account.
   */
  grants?: readonly GcpIamGrant[];
  /** Service agents that may run the host as a minted account. @default ["serverless-robot-prod"] */
  actAs?: readonly ServiceAgent[];
}) {
  const hasGrants = options.bindings.some((binding) => (binding.data?.iam?.length ?? 0) > 0);
  const userSa =
    options.userServiceAccount !== undefined && options.userServiceAccount.length > 0
      ? options.userServiceAccount
      : undefined;
  const managed =
    userSa === undefined &&
    (options.effectNative || hasGrants || options.output?.managedServiceAccount === true);

  let serviceAccount: string;
  let created = false;
  if (userSa !== undefined) {
    serviceAccount = userSa;
  } else if (managed) {
    const ensured = yield* ensureHostServiceAccount({
      project: options.project,
      hostType: options.hostType,
      resourceName: options.resourceName,
      actAs: options.actAs,
    });
    serviceAccount = ensured.email;
    created = ensured.created;
  } else {
    serviceAccount = yield* defaultComputeServiceAccount(options.project);
  }

  // Grants recorded against a different account (the host switched
  // identity) belong to that account; never replay them onto this one.
  const previous =
    options.output?.serviceAccount === serviceAccount ? options.output.iamGrants : undefined;
  const synced = yield* syncHostIam({
    project: options.project,
    serviceAccount,
    managed,
    bindings:
      options.grants === undefined || options.grants.length === 0
        ? options.bindings
        : [...options.bindings, { sid: "GCP.Run.secretEnv", data: { iam: [...options.grants] } }],
    previous,
  }).pipe(
    Effect.tapError(() =>
      created
        ? deleteHostServiceAccount({
            project: options.project,
            email: serviceAccount,
          }).pipe(Effect.ignore)
        : Effect.void,
    ),
  );

  const uniqueId = yield* serviceAccountUniqueId(serviceAccount).pipe(
    Effect.tapError(() =>
      created
        ? deleteHostServiceAccount({ project: options.project, email: serviceAccount }).pipe(
            Effect.ignore,
          )
        : Effect.void,
    ),
  );

  return {
    serviceAccount,
    uniqueId,
    managed,
    env: synced.env,
    grants: synced.grants,
    /** Undo a service account minted by this reconcile. */
    cleanup: created
      ? deleteHostServiceAccount({
          project: options.project,
          email: serviceAccount,
          grants: synced.grants,
        }).pipe(Effect.ignore)
      : Effect.void,
  };
});

/** Release a host's runtime identity on delete. */
export const releaseHostIdentity = (output: {
  project: string;
  serviceAccount: string | undefined;
  managedServiceAccount: boolean;
  iamGrants?: readonly AppliedIamGrant[];
}) =>
  output.serviceAccount === undefined || !output.managedServiceAccount
    ? Effect.void
    : deleteHostServiceAccount({
        project: output.project,
        email: output.serviceAccount,
        grants: output.iamGrants ?? [],
      });

/**
 * Env every Effect-native container needs to rebuild its `Stack` at boot
 * (`stackFromEnv` in the bootstrap) — the GCP counterpart of the
 * `alchemyEnv` block on `AWS.ECS.Task` / `AWS.Lambda.Function`.
 */
export const alchemyRuntimeEnv = Effect.gen(function* () {
  const stack = yield* Stack;
  return {
    ALCHEMY_STACK_NAME: stack.name,
    ALCHEMY_STAGE: stack.stage,
    ALCHEMY_PHASE: "runtime",
  } as Record<string, string>;
});

export interface ContainerEnvVar {
  name?: string;
  value?: string | Redacted.Redacted<string>;
  valueSource?: unknown;
}

/**
 * Merge env maps into a container's env list without mutating either.
 * Later sources win by name; an explicit entry already on the container
 * (the user's own `containers[].env`) wins over every injected value, and
 * a name never appears twice (Cloud Run rejects duplicates).
 *
 * A `Redacted` value stays `Redacted` (around the string the process
 * reads), so the host's provider moves it to Secret Manager; see
 * `sealSecretEnv`.
 */
export const mergeContainerEnv = <V extends ContainerEnvVar>(
  explicit: readonly V[] | undefined,
  ...injected: ReadonlyArray<Record<string, unknown> | undefined>
): V[] => {
  const byName = new Map<string, V>();
  for (const source of injected) {
    for (const [name, value] of Object.entries(source ?? {})) {
      const text = envString(value);
      if (text === undefined) continue;
      byName.set(name, {
        name,
        value: Redacted.isRedacted(value) ? Redacted.make(text) : text,
      } as V);
    }
  }
  for (const entry of explicit ?? []) {
    if (entry.name === undefined) continue;
    byName.set(entry.name, entry);
  }
  return [...byName.values()].sort((left, right) =>
    (left.name ?? "").localeCompare(right.name ?? ""),
  );
};

/** Volume name and mount path Cloud Run uses for Cloud SQL Unix sockets. */
export const CLOUD_SQL_VOLUME = "cloudsql";
export const CLOUD_SQL_MOUNT_PATH = "/cloudsql";

type MountTemplate = {
  vpcAccess?: { networkInterfaces?: Array<{ tags?: string[] }> };
  volumes?: Array<{
    name?: string;
    cloudSqlInstance?: { instances?: string[] };
  }>;
  containers?: Array<{
    volumeMounts?: Array<{ name?: string; mountPath?: string }>;
  }>;
};

/**
 * Network tag on the Direct VPC egress interface an NFS mount gives its
 * host, so a later deploy can tell it from one the user configured.
 */
export const BOUND_NETWORK_TAG = "alchemy-mount";

const hasBoundNetwork = (template: MountTemplate | undefined) =>
  (template?.vpcAccess?.networkInterfaces ?? []).some((item) =>
    (item.tags ?? []).includes(BOUND_NETWORK_TAG),
  );

/** Prefix of the volume names Alchemy gives bound volumes. */
const BOUND_VOLUME_PREFIX = "alchemy-";

/** The name Alchemy gives a bound volume: derived from its mount path. */
export const boundVolumeName = (mountPath: string) =>
  `${BOUND_VOLUME_PREFIX}${fnv1a64(mountPath).slice(0, 12)}`;

/** Whether a volume was attached by a `Mount*` binding. */
export const isBoundVolume = (volume: { name?: string }) =>
  (volume.name ?? "").startsWith(BOUND_VOLUME_PREFIX);

/** Whether any binding attaches a volume or a Cloud SQL socket. */
export const hasBoundVolumes = (bindings: readonly ResourceBinding<GcpHostBinding>[]) =>
  bindings.some(
    (binding) =>
      (binding.data?.volumes ?? []).length > 0 ||
      (binding.data?.cloudSqlInstances ?? []).length > 0,
  );

/**
 * Mount the Cloud SQL instances requested by bindings (`cloudSqlInstances`)
 * as the `cloudsql` volume on the first container, so each instance's
 * socket appears at `/cloudsql/{connectionName}`. Instances the user
 * already declared on a `cloudsql` volume are kept.
 */
const mountCloudSqlInstances = <T extends MountTemplate>(
  template: T,
  bindings: readonly ResourceBinding<GcpHostBinding>[],
): T => {
  const requested = bindings.flatMap((binding) => binding.data?.cloudSqlInstances ?? []);
  if (requested.length === 0) return template;
  const existing = template.volumes?.find((volume) => volume.name === CLOUD_SQL_VOLUME);
  const instances = [
    ...new Set([...(existing?.cloudSqlInstance?.instances ?? []), ...requested]),
  ].sort();
  const volumes = [
    ...(template.volumes ?? []).filter((volume) => volume.name !== CLOUD_SQL_VOLUME),
    { name: CLOUD_SQL_VOLUME, cloudSqlInstance: { instances } },
  ];
  const containers = (template.containers ?? []).map((container, index) =>
    index === 0 && !(container.volumeMounts ?? []).some((mount) => mount.name === CLOUD_SQL_VOLUME)
      ? {
          ...container,
          volumeMounts: [
            ...(container.volumeMounts ?? []),
            { name: CLOUD_SQL_VOLUME, mountPath: CLOUD_SQL_MOUNT_PATH },
          ],
        }
      : container,
  );
  return { ...template, volumes, containers };
};

/**
 * Mount every volume the host's bindings attach: the `Mount*` bindings'
 * volumes (named after their mount path, see {@link boundVolumeName}) and
 * the Cloud SQL sockets `GCP.SQL.Connect` asks for, all on the first
 * (main) container. Bound volumes left over from bindings that are gone
 * are dropped; volumes the user declared are kept.
 */
export const mountBoundVolumes = <T extends MountTemplate>(
  template: T,
  bindings: readonly ResourceBinding<GcpHostBinding>[],
): T => {
  const bound = new Map<string, BoundVolume>();
  for (const volume of bindings.flatMap((binding) => binding.data?.volumes ?? [])) {
    bound.set(volume.mountPath, volume);
  }
  const ordered = [...bound.values()].sort((left, right) =>
    left.mountPath.localeCompare(right.mountPath),
  );
  const names = new Set(ordered.map((volume) => boundVolumeName(volume.mountPath)));
  const declared = (template.volumes ?? []).filter((volume) => !isBoundVolume(volume));
  const volumes = [
    ...declared,
    ...ordered.map((volume) => ({ ...volume.source, name: boundVolumeName(volume.mountPath) })),
  ];
  const containers = (template.containers ?? []).map((container, index) => {
    if (index !== 0) return container;
    const mounts = (container.volumeMounts ?? []).filter(
      (mount) => !isBoundVolume(mount) || names.has(mount.name!),
    );
    const mounted = new Set(mounts.map((mount) => mount.name));
    if (ordered.length === 0 && mounts.length === (container.volumeMounts ?? []).length) {
      return container;
    }
    return {
      ...container,
      volumeMounts: [
        ...mounts,
        ...ordered
          .map((volume) => ({
            name: boundVolumeName(volume.mountPath),
            mountPath: volume.mountPath,
          }))
          .filter((mount) => !mounted.has(mount.name)),
      ],
    };
  });
  return mountCloudSqlInstances(
    {
      ...template,
      volumes: template.volumes === undefined && volumes.length === 0 ? undefined : volumes,
      containers: template.containers === undefined ? undefined : containers,
    },
    bindings,
  );
};

/**
 * When the live template still has volumes a binding that is now gone
 * attached, make the desired template state its volumes and main-container
 * mounts explicitly (an empty list rather than "unmanaged"), so the host
 * sees the difference and removes them.
 */
export const clearStaleBoundVolumes = <T extends MountTemplate>(
  template: T,
  observed: MountTemplate | undefined,
): T => {
  const staleVolumes =
    (observed?.volumes ?? []).some(isBoundVolume) ||
    (observed?.containers?.[0]?.volumeMounts ?? []).some(isBoundVolume);
  if (!staleVolumes) return template;
  return {
    ...template,
    volumes: template.volumes ?? [],
    containers: template.containers?.map((container, index) =>
      index === 0 ? { ...container, volumeMounts: container.volumeMounts ?? [] } : container,
    ),
  };
};

/**
 * Whether the live template still has the VPC egress an NFS mount added
 * though no mount needs it and the user declares none. A Job keeps its
 * observed `vpcAccess` when none is declared, so it must drop this one
 * explicitly, by sending its template without `vpcAccess` (Cloud Run
 * rejects an empty one). A Service or WorkerPool replaces its whole
 * template, so removing the mount's volume removes the egress too.
 */
export const hasStaleBoundNetwork = (
  template: { vpcAccess?: unknown },
  observed: MountTemplate | undefined,
) => template.vpcAccess === undefined && hasBoundNetwork(observed);

/** Two mounted volumes need Direct VPC egress on different networks. */
export class BoundNetworkConflict extends Data.TaggedError("GCP.BoundNetworkConflict")<{
  networks: string[];
}> {
  override get message() {
    return `The host's mounts are on different VPC networks (${this.networks.join(", ")}), but Direct VPC egress uses one. Set the host's vpcAccess to reach them all.`;
  }
}

type NetworkTemplate = {
  vpcAccess?: cloudrun.GoogleCloudRunV2VpcAccess;
  executionEnvironment?: string;
};

/**
 * Give the host what its mounted volumes need to be reached: Direct VPC
 * egress on the network an NFS volume lives on (unless the host declares
 * its own `vpcAccess`), and the second-generation sandbox NFS needs
 * (unless the host declares its execution environment).
 */
export const connectBoundVolumes = <T extends NetworkTemplate>(
  template: T,
  bindings: readonly ResourceBinding<GcpHostBinding>[],
  options: { executionEnvironment: boolean } = { executionEnvironment: true },
): Effect.Effect<T, BoundNetworkConflict> =>
  Effect.gen(function* () {
    const volumes = bindings.flatMap((binding) => binding.data?.volumes ?? []);
    const interfaces = new Map<string, { network: string; subnetwork?: string; tags: string[] }>();
    for (const volume of volumes) {
      if (volume.network === undefined || volume.network === "") continue;
      interfaces.set(
        `${volume.network}/${volume.subnetwork ?? ""}`,
        volume.subnetwork === undefined
          ? { network: volume.network, tags: [BOUND_NETWORK_TAG] }
          : { network: volume.network, subnetwork: volume.subnetwork, tags: [BOUND_NETWORK_TAG] },
      );
    }
    const next = { ...template };
    if (next.vpcAccess === undefined && interfaces.size > 0) {
      const networks = [...new Set([...interfaces.values()].map((item) => item.network))];
      if (interfaces.size > 1) {
        return yield* new BoundNetworkConflict({ networks });
      }
      next.vpcAccess = {
        networkInterfaces: [...interfaces.values()],
        egress: "PRIVATE_RANGES_ONLY",
      };
    }
    if (
      options.executionEnvironment &&
      next.executionEnvironment === undefined &&
      volumes.some((volume) => volume.source.nfs !== undefined)
    ) {
      next.executionEnvironment = "EXECUTION_ENVIRONMENT_GEN2";
    }
    return next;
  });

/**
 * Generated entry for an Effect-native GCP container: imports only
 * `@alchemy.run/gcp/Bootstrap/<module>` plus the user's `main`. The runtime
 * flag is raised before the user's module evaluates (hence the dynamic
 * import) so module-scope code sees it.
 */
export const makeGcpBootstrap =
  (module: "CloudRun" | "CloudRunJob", handler: string) =>
  (importPath: string): string =>
    `
import { bootstrap } from "@alchemy.run/gcp/Bootstrap/${module}";

globalThis.__ALCHEMY_RUNTIME__ = true;
const { ${handler}: entrypoint } = await import(${JSON.stringify(importPath)});

await bootstrap(entrypoint);
`;
