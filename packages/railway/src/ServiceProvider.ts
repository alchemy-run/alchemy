import { Query, type UnwrapPlan } from "@distilled.cloud/core/query";
import {
  Railway,
  type DeploymentTriggerCreateInput,
  type DeploymentTriggerUpdateInput,
  type RestartPolicyType,
  type Service as RailwayService,
  type ServiceCreateInput,
  type ServiceInstance as RailwayServiceInstance,
  type ServiceInstanceAutoDeployUpdateInput,
  type ServiceInstanceUpdateInput,
  type VariableUpsertInput,
} from "@distilled.cloud/railway";
import { Unowned } from "alchemy/AdoptPolicy";
import { AlchemyContext } from "alchemy/AlchemyContext";
import * as Bundle from "alchemy/Bundle/Bundle";
import { deepEqual, isResolved, stripEffects } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Stack } from "alchemy/Stack";
import { reveal } from "alchemy/Util/Redaction";
import { sha256Object } from "alchemy/Util/sha256";
import { tarGzipDirectory } from "alchemy/Util/tarGzip";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type * as Types from "effect/Types";
import { environmentPatchCommit, waitUntilDeleted, projectServices } from "./GraphQL.ts";
import {
  collectBindingState,
  createRailwayHostedSupport,
  DEFAULT_PORT,
  plainEnvValue,
  toEnvRecord,
} from "./hosted.ts";
import { serviceLogs, serviceTail } from "./internal/Logs.ts";
import {
  hashRailwayLocalContext,
  prepareRailwayLocalContext,
  resolveRailwayServiceSource,
  ServiceSourceInvalid,
  type RailwayLocalContextSource,
} from "./local-context.ts";
import { createRailwayName, matchesAlchemyPhysicalName } from "./Metadata.ts";
import { assertHostDisk, type MountSpec } from "./MountVolume.ts";
import { ownedProjects } from "./Project.ts";
import { RPC_TOKEN_ENV } from "./rpc-token.ts";
import { Service, type ServiceProps } from "./Service.ts";
import {
  readServiceBuilder,
  syncServiceBuilder,
  validateServiceBuilder,
} from "./ServiceBuilder.ts";
import { readServiceCheckSuites, syncCheckSuites } from "./ServiceChecks.ts";
import { readServiceConfigFile, syncServiceConfigFile } from "./ServiceConfigFile.ts";
import {
  deleteOwnedServiceDomain,
  ensureServiceDomain,
  findServiceDomainById,
  listServiceDomains,
  type ServiceDomainRecord,
} from "./ServiceDomain.ts";
import {
  readServiceImageUpdates,
  syncServiceImageUpdates,
  validateImageUpdates,
  type ObservedImageUpdates,
} from "./ServiceImageUpdates.ts";
import { readServiceIpv6Egress, syncServiceIpv6Egress } from "./ServiceIpv6Egress.ts";
import { readServiceLimits, syncServiceLimits, type ServiceLimits } from "./ServiceLimits.ts";
import { readServicePlacement, syncServicePlacement } from "./ServiceRegion.ts";
import { withEnvironmentConfigLock } from "./transient.ts";
import { uploadDeployTarball } from "./Up.ts";
import { attachVolumeToService, listServiceVolumes } from "./Volume.ts";

export { ServiceBuilderConflict, ServiceBuilderNotApplied } from "./ServiceBuilder.ts";
export { ServiceConfigFileNotApplied } from "./ServiceConfigFile.ts";
export { ServiceIpv6EgressNotApplied } from "./ServiceIpv6Egress.ts";
export {
  ServiceImageUpdatesInvalid,
  ServiceImageUpdatesNotApplied,
} from "./ServiceImageUpdates.ts";
export { ServiceWaitForChecksNotApplied } from "./ServiceChecks.ts";
export { ServiceRegionNotApplied } from "./ServiceRegion.ts";

const serviceFields = <E>(service: Query<RailwayService, E>) => ({
  id: service.id,
  name: service.name,
  deletedAt: service.deletedAt,
});
type CloudService = UnwrapPlan<ReturnType<typeof serviceFields>>;

const instanceFields = <E>(instance: Query<RailwayServiceInstance, E>) => ({
  deletedAt: instance.deletedAt,
  source: instance.source.pipe(Query.map((source) => ({ image: source.image, repo: source.repo }))),
  region: instance.region,
  sleepApplication: instance.sleepApplication,
  latestDeployment: instance.latestDeployment.pipe(
    Query.map((deployment) => ({ id: deployment.id, status: deployment.status })),
  ),
  activeDeployments: instance.activeDeployments.pipe(
    Query.map((deployment) => ({ id: deployment.id, status: deployment.status })),
  ),
  buildCommand: instance.buildCommand,
  cronSchedule: instance.cronSchedule,
  dockerfilePath: instance.dockerfilePath,
  drainingSeconds: instance.drainingSeconds,
  healthcheckPath: instance.healthcheckPath,
  healthcheckTimeout: instance.healthcheckTimeout,
  numReplicas: instance.numReplicas,
  overlapSeconds: instance.overlapSeconds,
  preDeployCommand: instance.preDeployCommand,
  restartPolicyMaxRetries: instance.restartPolicyMaxRetries,
  restartPolicyType: instance.restartPolicyType,
  rootDirectory: instance.rootDirectory,
  startCommand: instance.startCommand,
  watchPatterns: instance.watchPatterns,
});
type ServiceInstanceResponse = UnwrapPlan<ReturnType<typeof instanceFields>>;

/** Mutable builder for a {@link ServiceInstanceUpdateInput} delta. */
type InstanceSettingsDelta = Types.Mutable<ServiceInstanceUpdateInput>;

export {
  ServiceContextPathInvalid,
  ServiceContextPathUnsupported,
  ServiceContextSymlinkUnsupported,
  ServiceContextTooLarge,
  ServiceDockerfileOutsideContext,
  ServiceDockerfilePathInvalid,
  ServiceImageOrMainRequired,
  ServiceSourceInvalid,
} from "./local-context.ts";

export class ServiceNotCreated extends Data.TaggedError("Railway.ServiceNotCreated")<{
  resourceName: string;
  projectId: string;
  /** Railway's rejection of `serviceCreate`, when there was one. */
  cause?: unknown;
}> {}

export class ServiceProjectRequired extends Data.TaggedError("Railway.ServiceProjectRequired")<{
  message: string;
}> {}

export class ServiceDeployFailed extends Data.TaggedError("Railway.ServiceDeployFailed")<{
  serviceId: string;
  status: string;
  deploymentId: string | undefined;
  logs: string;
}> {
  override get message() {
    return this.logs.length > 0
      ? `Service deploy ${this.status}: ${this.logs}`
      : `Service deploy ${this.status}`;
  }
}

class ServicePending extends Data.TaggedError("Railway.ServicePending")<{
  serviceId: string;
  status: string;
}> {
  override get message() {
    return `Railway has no instance of service ${this.serviceId} in this environment yet (${this.status})`;
  }
}

class ServiceDeployPending extends Data.TaggedError("Railway.ServiceDeployPending")<{
  serviceId: string;
  status: string;
}> {
  override get message() {
    return `deployment still ${this.status}`;
  }
}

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

const isGoneService = (service: CloudService | undefined) =>
  service === undefined || service.deletedAt != null;

const isGoneInstance = (instance: ServiceInstanceResponse | undefined) =>
  instance === undefined || instance.deletedAt != null;

const resolveName = (id: string, name: string | undefined, existing?: string) =>
  Effect.gen(function* () {
    if (name !== undefined) return name;
    if (existing !== undefined) return existing;
    return yield* createRailwayName(id);
  });

const readService = Query.fn((id: string) => serviceFields(Railway.service({ id })));

const readInstance = Query.fn((environmentId: string, serviceId: string) =>
  instanceFields(Railway.serviceInstance({ environmentId, serviceId })),
);

const getById = (serviceId: string) =>
  readService(serviceId).pipe(
    Effect.map((service) => (isGoneService(service) ? undefined : service)),
    Effect.catchTag("RailwayNotFound", () => Effect.undefined),
  );

const getInstance = (environmentId: string, serviceId: string) =>
  readInstance(environmentId, serviceId).pipe(
    Effect.map((instance) => (isGoneInstance(instance) ? undefined : instance)),
    Effect.catchTag("RailwayNotFound", () => Effect.undefined),
  );

const listProjectServices = (projectId: string) =>
  projectServices(projectId, serviceFields).pipe(
    Effect.map((services) => services.filter((node) => !isGoneService(node))),
    Effect.catchTag("RailwayNotFound", () => Effect.succeed([] as CloudService[])),
  );

const findByName = (projectId: string, name: string) =>
  listProjectServices(projectId).pipe(
    Effect.map((services) => services.find((service) => service.name === name)),
  );

const sameImage = (observed: string | null | undefined, desired: string) => {
  if (observed == null || observed.length === 0) return false;
  if (observed === desired) return true;
  if (observed === `${desired}:latest` || desired === `${observed}:latest`) {
    return true;
  }
  return observed.endsWith(`/${desired}`) || observed.endsWith(`/${desired}:latest`);
};

const deployReady = (status: string | undefined) => status === "SUCCESS" || status === "SLEEPING";

const deployFailed = (status: string | undefined) =>
  status === "FAILED" || status === "CRASHED" || status === "REMOVED";

const undef = <T>(value: T | null | undefined): T | undefined =>
  value == null ? undefined : value;

const sameWatchPatterns = (
  observed: readonly string[] | null | undefined,
  desired: readonly string[] | undefined,
) => desired === undefined || deepEqual([...(observed ?? [])], [...desired]);

const samePreDeployCommand = (observed: unknown, desired: string | null | undefined) =>
  desired === undefined ||
  (desired === null
    ? observed == null || (Array.isArray(observed) && observed.length === 0)
    : observed === desired ||
      (Array.isArray(observed) && observed.length === 1 && observed[0] === desired));

const sameStartCommand = (observed: unknown, desired: string | null | undefined) =>
  desired === undefined ||
  (desired === null ? observed == null || observed === "" : observed === desired);

const assignIfChanged = <K extends keyof InstanceSettingsDelta>(
  input: InstanceSettingsDelta,
  key: K,
  desired: InstanceSettingsDelta[K] | undefined,
  observed: unknown,
): boolean => {
  if (desired === undefined) return false;
  if (desired === null ? observed == null : deepEqual(undef(observed as never), desired)) {
    return false;
  }
  input[key] = desired;
  return true;
};

const instanceSettingsDelta = (input: {
  instance: ServiceInstanceResponse | undefined;
  sourceImage: string | undefined;
  sourceRepo: string | undefined;
  registryCredentials: { username: string; password: Redacted.Redacted<string> } | undefined;
  props: {
    rootDirectory?: string;
    buildCommand?: string;
    preDeploy?: { command: string | null };
    startCommand?: string | null;
    healthcheckPath?: string | null;
    healthcheck?: string;
    healthcheckTimeout?: number;
    cronSchedule?: string;
    restartPolicyType?: RestartPolicyType;
    restartPolicyMaxRetries?: number;
    drainingSeconds?: number;
    overlapSeconds?: number;
    sleepApplication?: boolean;
    dockerfilePath?: string | null;
    watchPatterns?: string[];
  };
}): ServiceInstanceUpdateInput | undefined => {
  const instance = input.instance;
  const delta: InstanceSettingsDelta = {};
  let changed = false;

  if (input.sourceRepo !== undefined) {
    if (undef(instance?.source?.repo) !== input.sourceRepo) {
      delta.source = { repo: input.sourceRepo };
      changed = true;
    }
  } else if (
    input.sourceImage !== undefined &&
    !sameImage(instance?.source?.image, input.sourceImage)
  ) {
    delta.source = { image: input.sourceImage };
    changed = true;
  }

  if (input.registryCredentials !== undefined) {
    delta.registryCredentials = input.registryCredentials;
    changed = true;
  }

  // Placement is `deploy.multiRegionConfig`, not ServiceInstance.region.
  // Writing `region` here leaves the workspace default in place.
  changed =
    assignIfChanged(delta, "rootDirectory", input.props.rootDirectory, instance?.rootDirectory) ||
    changed;
  changed =
    assignIfChanged(delta, "buildCommand", input.props.buildCommand, instance?.buildCommand) ||
    changed;
  const preDeployCommand =
    input.props.preDeploy === undefined ? undefined : input.props.preDeploy.command;
  if (
    preDeployCommand !== undefined &&
    !samePreDeployCommand(instance?.preDeployCommand, preDeployCommand)
  ) {
    // Railway's GraphQL field is `[String]`. `null` is a no-op; `[]` clears.
    delta.preDeployCommand = preDeployCommand === null ? [] : [preDeployCommand];
    changed = true;
  }
  const startCommand = input.props.startCommand;
  if (startCommand !== undefined && !sameStartCommand(instance?.startCommand, startCommand)) {
    // Railway treats a `null` start command as no change; `""` clears it.
    delta.startCommand = startCommand === null ? "" : startCommand;
    changed = true;
  }
  if (input.props.healthcheckPath === null) {
    // Railway treats a `null` path as no change; `""` turns the check off.
    if (undef(instance?.healthcheckPath) !== undefined) {
      delta.healthcheckPath = "";
      changed = true;
    }
  } else {
    changed =
      assignIfChanged(
        delta,
        "healthcheckPath",
        input.props.healthcheckPath ?? input.props.healthcheck,
        instance?.healthcheckPath,
      ) || changed;
  }
  changed =
    assignIfChanged(
      delta,
      "healthcheckTimeout",
      input.props.healthcheckTimeout,
      instance?.healthcheckTimeout,
    ) || changed;
  changed =
    assignIfChanged(delta, "cronSchedule", input.props.cronSchedule, instance?.cronSchedule) ||
    changed;
  changed =
    assignIfChanged(
      delta,
      "restartPolicyType",
      input.props.restartPolicyType,
      instance?.restartPolicyType,
    ) || changed;
  changed =
    assignIfChanged(
      delta,
      "restartPolicyMaxRetries",
      input.props.restartPolicyMaxRetries,
      instance?.restartPolicyMaxRetries,
    ) || changed;
  changed =
    assignIfChanged(
      delta,
      "drainingSeconds",
      input.props.drainingSeconds,
      instance?.drainingSeconds,
    ) || changed;
  changed =
    assignIfChanged(
      delta,
      "overlapSeconds",
      input.props.overlapSeconds,
      instance?.overlapSeconds,
    ) || changed;
  changed =
    assignIfChanged(
      delta,
      "sleepApplication",
      input.props.sleepApplication,
      instance?.sleepApplication,
    ) || changed;
  changed =
    assignIfChanged(
      delta,
      "dockerfilePath",
      input.props.dockerfilePath,
      instance?.dockerfilePath,
    ) || changed;

  const watchPatterns = input.props.watchPatterns;
  if (watchPatterns !== undefined && !sameWatchPatterns(instance?.watchPatterns, watchPatterns)) {
    delta.watchPatterns = watchPatterns;
    changed = true;
  }

  // `serviceInstanceUpdate` defaults `numReplicas` to 1 when omitted.
  // Pass through the observed count so a dashboard/CLI scale is not
  // reset on an unrelated settings update.
  if (changed && instance?.numReplicas != null) {
    delta.numReplicas = instance.numReplicas;
  }

  return changed ? delta : undefined;
};

const listDeploymentTriggers = (projectId: string, environmentId: string, serviceId: string) =>
  Query.items(
    Railway.deploymentTriggers({ projectId, environmentId, serviceId, first: 50 }).pipe(
      Query.map((trigger) => ({
        id: trigger.id,
        branch: trigger.branch,
        repository: trigger.repository,
        provider: trigger.provider,
      })),
    ),
  ).pipe(
    Stream.runCollect,
    Effect.map((triggers) => Array.from(triggers)),
  );

const deploymentTriggerCreate = Query.fn((input: DeploymentTriggerCreateInput) => ({
  id: Railway.deploymentTriggerCreate({ input }).id,
}));

const deploymentTriggerUpdate = Query.fn(
  (args: { id: string; input: DeploymentTriggerUpdateInput }) => ({
    id: Railway.deploymentTriggerUpdate(args).id,
  }),
);

const deploymentTriggerDelete = Query.fn((id: string) => Railway.deploymentTriggerDelete({ id }));

class DeploymentTriggerPending extends Data.TaggedError("Railway.DeploymentTriggerPending")<{
  serviceId: string;
}> {}

/** Waits a bounded interval for a service's first deployment trigger to list. */
const awaitDeploymentTrigger = (projectId: string, environmentId: string, serviceId: string) =>
  listDeploymentTriggers(projectId, environmentId, serviceId).pipe(
    Effect.flatMap(([trigger]) =>
      trigger === undefined
        ? Effect.fail(new DeploymentTriggerPending({ serviceId }))
        : Effect.succeed(trigger),
    ),
    Effect.retry({
      while: (e) => e._tag === "Railway.DeploymentTriggerPending",
      times: 6,
      schedule: Schedule.spaced("5 seconds"),
    }),
  );

const syncBranch = Effect.fn(function* (input: {
  projectId: string;
  environmentId: string;
  serviceId: string;
  repo: string;
  branch: string | undefined;
}) {
  if (input.branch === undefined) return false;
  const triggers = yield* listDeploymentTriggers(
    input.projectId,
    input.environmentId,
    input.serviceId,
  );
  const current =
    triggers[0] ??
    (yield* deploymentTriggerCreate({
      branch: input.branch,
      environmentId: input.environmentId,
      projectId: input.projectId,
      provider: "github",
      repository: input.repo,
      serviceId: input.serviceId,
    }).pipe(
      Effect.as(undefined),
      // `serviceCreate` with a branch creates the service's trigger itself,
      // but Railway lists it only after a while and rejects a second one.
      // Update Railway's trigger once it lists; if none does, the rejection
      // was about something else.
      Effect.catchTag("RailwayValidationError", (error) =>
        awaitDeploymentTrigger(input.projectId, input.environmentId, input.serviceId).pipe(
          Effect.catchTag("Railway.DeploymentTriggerPending", () => Effect.fail(error)),
        ),
      ),
    ));
  if (current === undefined) return true;
  const branchChanged = current.branch !== input.branch;
  const repoChanged = current.repository !== input.repo;
  if (!branchChanged && !repoChanged) return false;
  yield* deploymentTriggerUpdate({
    id: current.id,
    input: {
      ...(branchChanged ? { branch: input.branch } : {}),
      ...(repoChanged ? { repository: input.repo } : {}),
    },
  });
  return true;
});

const clearDeploymentTriggers = Effect.fn(function* (input: {
  projectId: string;
  environmentId: string;
  serviceId: string;
}) {
  const triggers = yield* listDeploymentTriggers(
    input.projectId,
    input.environmentId,
    input.serviceId,
  );
  const github = triggers.filter((trigger) => trigger.provider === "github");
  yield* Effect.forEach(github, (trigger) => deploymentTriggerDelete(trigger.id));
  return github.length > 0;
});

const autoDeployStatus = Query.fn(
  (args: { environmentId: string; projectId: string; serviceId: string }) => ({
    enabled: Railway.serviceInstanceAutoDeployStatus(args).enabled,
  }),
);

const autoDeployUpdate = Query.fn((input: ServiceInstanceAutoDeployUpdateInput) => ({
  enabled: Railway.serviceInstanceAutoDeployUpdate({ input }).enabled,
}));

const syncAutoUpdates = Effect.fn(function* (input: {
  projectId: string;
  environmentId: string;
  serviceId: string;
  enabled: boolean | undefined;
}) {
  if (input.enabled === undefined) return;
  const status = yield* autoDeployStatus({
    environmentId: input.environmentId,
    projectId: input.projectId,
    serviceId: input.serviceId,
  });
  if (status.enabled === input.enabled) return;
  yield* autoDeployUpdate({
    enabled: input.enabled,
    environmentId: input.environmentId,
    projectId: input.projectId,
    serviceId: input.serviceId,
  });
});

/** Polls every 2 seconds, `times` more times, for the service's instance in the environment. */
const awaitInstance = (environmentId: string, serviceId: string, times: number) =>
  getInstance(environmentId, serviceId).pipe(
    Effect.flatMap((instance) => {
      if (instance === undefined) {
        return Effect.fail(new ServicePending({ serviceId, status: "creating" }));
      }
      return Effect.succeed(instance);
    }),
    Effect.retry({
      while: (e) => e._tag === "Railway.ServicePending",
      times,
      schedule: Schedule.spaced("2 seconds"),
    }),
  );

// serviceCreate fans the instance out to each environment asynchronously;
// wait a bounded interval for it to appear.
const waitForInstance = (environmentId: string, serviceId: string) =>
  awaitInstance(environmentId, serviceId, 10).pipe(
    Effect.catchTag("Railway.ServicePending", () => getInstance(environmentId, serviceId)),
  );

const deploymentLogs = Query.fn((deploymentId: string) =>
  Railway.deploymentLogs({ deploymentId, limit: 80 }).pipe(
    Query.map((row) => ({ message: row.message, severity: row.severity })),
  ),
);

const fetchDeployLogs = (deploymentId: string | undefined) =>
  deploymentId === undefined || deploymentId.length === 0
    ? Effect.succeed("")
    : deploymentLogs(deploymentId).pipe(
        Effect.map((rows) =>
          rows
            .map((row) => (row.severity != null ? `[${row.severity}] ${row.message}` : row.message))
            .join("\n"),
        ),
        Effect.orElseSucceed(() => ""),
      );

// Railway builds routinely take 60–90s, exceed 90s when its build queue is
// busy, and a compiled image (a Rust crate) or a slow health check takes
// minutes. Giving up early fails a deploy Railway then finishes, and the next
// run redeploys it. Allow up to 10 minutes, bounding both the retry count and
// time spent in API requests.
const DEPLOY_WAIT = { times: 60, spaced: "10 seconds", budget: "10 minutes" } as const;
const waitForDeployment = (environmentId: string, serviceId: string) =>
  Effect.gen(function* () {
    const instance = yield* getInstance(environmentId, serviceId);
    const latest = instance?.latestDeployment;
    const status = latest?.status;
    if (status !== undefined && deployFailed(status)) {
      const logs = yield* fetchDeployLogs(latest?.id);
      return yield* new ServiceDeployFailed({ serviceId, status, deploymentId: latest?.id, logs });
    }
    if (instance !== undefined && deployReady(status)) {
      return instance;
    }
    return yield* new ServiceDeployPending({ serviceId, status: status ?? "pending" });
  }).pipe(
    Effect.retry({
      while: (e) => e._tag === "Railway.ServiceDeployPending",
      times: DEPLOY_WAIT.times,
      schedule: Schedule.spaced(DEPLOY_WAIT.spaced),
    }),
    Effect.timeoutOrElse({
      duration: DEPLOY_WAIT.budget,
      orElse: () => Effect.fail(new ServiceDeployPending({ serviceId, status: "pending" })),
    }),
  );

type DeployRef = { id: string; status: string | undefined };

const asDeployRef = (
  row: { id: string; status?: string | null } | undefined,
): DeployRef | undefined =>
  row === undefined ? undefined : { id: row.id, status: row.status ?? undefined };

const matchUploadedDeployment = (
  instance: ServiceInstanceResponse | undefined,
  deploymentId: string,
): DeployRef | undefined => {
  const latest = instance?.latestDeployment;
  if (latest?.id === deploymentId) return asDeployRef(latest);
  return asDeployRef(
    (instance?.activeDeployments ?? []).find((deployment) => deployment.id === deploymentId),
  );
};

const listUploadedDeployment = (input: {
  deploymentId: string;
  serviceId: string;
  environmentId: string;
}) =>
  Query.items(
    Railway.deployments({
      first: 10,
      input: { serviceId: input.serviceId, environmentId: input.environmentId },
    }).pipe(Query.map((deployment) => ({ id: deployment.id, status: deployment.status }))),
  ).pipe(
    Stream.filter((row) => row.id === input.deploymentId),
    Stream.take(1),
    Stream.runCollect,
    Effect.map((chunk) => Array.from(chunk)[0]),
    Effect.timeoutOrElse({ duration: "8 seconds", orElse: () => Effect.undefined }),
    Effect.catchTag("RailwayNotFound", () => Effect.undefined),
  );

const waitForDeploymentById = (input: {
  deploymentId: string;
  serviceId: string;
  environmentId: string;
}) =>
  Effect.gen(function* () {
    // Poll the instance, not `deployment(id)`. Distilled's deployment
    // query is a huge nested selection that 404s/times out for /up ids;
    // `serviceInstance.latestDeployment` is the same record the rest of
    // reconcile already uses. The placeholder `hashicorp/http-echo`
    // deploy often FAILED (wrong port / no `/health`) before `railway up`
    // replaces it — do not inherit that FAILED onto this wait.
    const instance = yield* getInstance(input.environmentId, input.serviceId);
    const match =
      matchUploadedDeployment(instance, input.deploymentId) ??
      asDeployRef(yield* listUploadedDeployment(input));
    if (match === undefined) {
      return yield* new ServiceDeployPending({ serviceId: input.serviceId, status: "pending" });
    }
    const status = match.status;
    if (status !== undefined && deployFailed(status)) {
      const logs = yield* fetchDeployLogs(match.id);
      return yield* new ServiceDeployFailed({
        serviceId: input.serviceId,
        status,
        deploymentId: match.id,
        logs,
      });
    }
    if (instance !== undefined && deployReady(status)) {
      return instance;
    }
    return yield* new ServiceDeployPending({
      serviceId: input.serviceId,
      status: status ?? "pending",
    });
  }).pipe(
    Effect.retry({
      while: (e) => e._tag === "Railway.ServiceDeployPending",
      times: DEPLOY_WAIT.times,
      schedule: Schedule.spaced(DEPLOY_WAIT.spaced),
    }),
    // Surface the budget as a pending deploy so the final check below still
    // reports a ready instance, or a failed deploy with its logs.
    Effect.timeoutOrElse({
      duration: DEPLOY_WAIT.budget,
      orElse: () =>
        Effect.fail(new ServiceDeployPending({ serviceId: input.serviceId, status: "pending" })),
    }),
    Effect.catchTag("Railway.ServiceDeployPending", (pending) =>
      Effect.gen(function* () {
        const instance = yield* getInstance(input.environmentId, input.serviceId);
        const match =
          matchUploadedDeployment(instance, input.deploymentId) ??
          asDeployRef(yield* listUploadedDeployment(input));
        const status = match?.status;
        if (match !== undefined && status !== undefined && deployFailed(status)) {
          const logs = yield* fetchDeployLogs(match.id);
          return yield* new ServiceDeployFailed({
            serviceId: input.serviceId,
            status,
            deploymentId: match.id,
            logs,
          });
        }
        if (instance !== undefined && deployReady(status)) {
          return instance;
        }
        return yield* new ServiceDeployPending({
          serviceId: input.serviceId,
          status: status ?? pending.status,
        });
      }).pipe(Effect.timeoutOrElse({ duration: "10 seconds", orElse: () => Effect.fail(pending) })),
    ),
  );

const variableUpsert = Query.fn((input: VariableUpsertInput) => Railway.variableUpsert({ input }));

const readVariables = Query.fn(
  (args: { projectId: string; environmentId: string; serviceId: string; unrendered: boolean }) =>
    Railway.variables(args),
);

const upsertVariable = (input: {
  projectId: string;
  environmentId: string;
  serviceId: string;
  name: string;
  value: string;
}) =>
  variableUpsert({
    projectId: input.projectId,
    environmentId: input.environmentId,
    serviceId: input.serviceId,
    name: input.name,
    value: Redacted.make(input.value),
    skipDeploys: true,
  });

const asVariableMap = (variables: unknown): Record<string, string> => {
  // distilled marks the variables map sensitive, so it arrives as Redacted.
  const value = reveal(variables);
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") {
      out[key] = item;
    }
  }
  return out;
};

const listVariableMap = (projectId: string, environmentId: string, serviceId: string) =>
  readVariables({ projectId, environmentId, serviceId, unrendered: true }).pipe(
    Effect.map(asVariableMap),
    Effect.catchTag("RailwayNotFound", () => Effect.succeed({} as Record<string, string>)),
  );

const syncEnv = Effect.fn(function* (input: {
  projectId: string;
  environmentId: string;
  serviceId: string;
  desired: Record<string, string>;
}) {
  if (Object.keys(input.desired).length === 0) return false;
  const observed = yield* listVariableMap(input.projectId, input.environmentId, input.serviceId);
  let changed = false;
  for (const [name, value] of Object.entries(input.desired)) {
    if (observed[name] !== value) {
      yield* upsertVariable({
        projectId: input.projectId,
        environmentId: input.environmentId,
        serviceId: input.serviceId,
        name,
        value,
      });
      changed = true;
    }
  }
  return changed;
});

const syncMounts = Effect.fn(function* (input: {
  environmentId: string;
  projectId: string;
  serviceId: string;
  mounts: MountSpec[];
}) {
  for (const mount of input.mounts) {
    yield* attachVolumeToService({
      environmentId: input.environmentId,
      projectId: input.projectId,
      serviceId: input.serviceId,
      volumeId: mount.volumeId,
      mountPath: mount.path,
    });
  }
});

const serviceCreate = Query.fn((input: ServiceCreateInput) =>
  serviceFields(Railway.serviceCreate({ input })),
);

const serviceUpdate = Query.fn((id: string, name: string) =>
  serviceFields(Railway.serviceUpdate({ id, input: { name } })),
);

const serviceDisconnect = Query.fn((id: string) => ({ id: Railway.serviceDisconnect({ id }).id }));

const serviceInstanceUpdate = Query.fn(
  (args: { environmentId: string; serviceId: string; input: ServiceInstanceUpdateInput }) =>
    Railway.serviceInstanceUpdate(args),
);

const serviceInstanceDeploy = Query.fn((environmentId: string, serviceId: string) =>
  Railway.serviceInstanceDeployV2({ environmentId, serviceId }),
);

// Railway does not fan an existing service out to other environments, so a
// Service attaching to one in a new environment adds its instance through
// the environment config, as Railway's own IaC does.
const ensureInstance = (input: {
  environmentId: string;
  serviceId: string;
  source: { image: string } | { repo: string } | undefined;
}) =>
  Effect.gen(function* () {
    const existing = yield* getInstance(input.environmentId, input.serviceId);
    if (existing !== undefined) return existing;
    yield* withEnvironmentConfigLock(
      input.environmentId,
      environmentPatchCommit({
        environmentId: input.environmentId,
        commitMessage: "Add service instance",
        patch: { services: { [input.serviceId]: input.source ? { source: input.source } : {} } },
      }),
    );
    // A new environment materializes every added instance at once, which can
    // take minutes; without the instance, later calls fail far from the cause.
    return yield* awaitInstance(input.environmentId, input.serviceId, 40);
  });

// Railway keeps one service per project with an instance per environment.
// Scoping by `environmentId` removes only that instance; Railway drops the
// service once no instances remain. Omitting it deletes every environment.
const serviceDelete = Query.fn((id: string, environmentId: string | undefined) =>
  Railway.serviceDelete({ id, environmentId }),
);

const toAttrs = (input: {
  service: CloudService;
  instance: ServiceInstanceResponse | undefined;
  domain: ServiceDomainRecord | undefined;
  projectId: string;
  environmentId: string;
  port: number | undefined;
  codeHash: string;
  rpcToken: string;
  region: string | undefined;
  replicas?: number | undefined;
  limits?: ServiceLimits | undefined;
  builder?: string | undefined;
  configFile?: string | undefined;
  ipv6Egress: boolean | undefined;
  imageUpdates?: ObservedImageUpdates | undefined;
  waitForChecks?: boolean | undefined;
  registryCredentialsHash?: string | undefined;
}): Service["Attributes"] => ({
  serviceId: input.service.id,
  name: input.service.name,
  projectId: input.projectId,
  environmentId: input.environmentId,
  image: input.instance?.source?.image ?? undefined,
  repo: input.instance?.source?.repo ?? undefined,
  healthcheckPath: input.instance?.healthcheckPath ?? undefined,
  healthcheckTimeout: input.instance?.healthcheckTimeout ?? undefined,
  replicas: input.replicas ?? input.instance?.numReplicas ?? undefined,
  limits: input.limits,
  buildCommand: input.instance?.buildCommand ?? undefined,
  builder: input.builder,
  startCommand: input.instance?.startCommand ?? undefined,
  cronSchedule: input.instance?.cronSchedule ?? undefined,
  rootDirectory: input.instance?.rootDirectory ?? undefined,
  configFile: input.configFile,
  region: input.region,
  ipv6Egress: input.ipv6Egress,
  imageUpdates: input.imageUpdates,
  waitForChecks: input.waitForChecks,
  port: input.port,
  url: input.domain?.url,
  domain: input.domain?.domain,
  dnsName: `${input.service.name}.railway.internal`,
  rpcToken: input.rpcToken,
  domainId: input.domain?.id,
  deploymentId: input.instance?.latestDeployment?.id,
  code: { hash: input.codeHash },
  ...(input.registryCredentialsHash === undefined
    ? {}
    : { registryCredentialsHash: input.registryCredentialsHash }),
});

/**
 * The registry credentials a reconcile writes, and their fingerprint. Railway
 * never returns stored credentials, so the fingerprint recorded in the
 * attributes stands in for the observed value: the credentials are written
 * when none were recorded (create, adoption) or when they changed, and left
 * alone otherwise, so an unchanged service is neither rewritten nor
 * redeployed.
 */
const registryCredentialsWrite = Effect.fn(function* (
  credentials: ServiceProps["registryCredentials"],
  recordedHash: string | undefined,
) {
  if (credentials === undefined) return { hash: undefined, write: undefined };
  const password = plainEnvValue(credentials.password) ?? "";
  const hash = yield* sha256Object({ username: credentials.username, password });
  return {
    hash,
    write:
      hash === recordedHash
        ? undefined
        : { username: credentials.username, password: Redacted.make(password) },
  };
});

export const ServiceProvider = () =>
  Provider.effect(
    Service,
    Effect.gen(function* () {
      const stack = yield* Stack;
      const { dotAlchemy } = yield* AlchemyContext;
      const virtualEntryPlugin = yield* Bundle.virtualEntryPlugin;
      const hosted = createRailwayHostedSupport({
        stackName: stack.name,
        stage: stack.stage,
        virtualEntryPlugin,
        dotAlchemy,
      });

      return Service.Provider.of({
        stables: ["serviceId", "projectId", "environmentId"],
        nuke: { dependsOn: ["Railway.Project"] },

        diff: Effect.fn(function* ({ news: desired, output }) {
          // Runtime exports contain Effects that remain unevaluated during
          // planning. The bundle hash covers their code; they must not prevent
          // code-only changes from reaching the hash comparison below.
          const news = stripEffects(desired);
          if (news === undefined || !isResolved(news)) return undefined;
          if (output === undefined) return undefined;
          const nextProject = projectIdOf(news.project);
          const projectChanged = nextProject !== undefined && nextProject !== output.projectId;
          const nextEnv = environmentIdOf(news.environment);
          const environmentChanged = nextEnv !== undefined && nextEnv !== output.environmentId;
          if (projectChanged || environmentChanged) {
            return { action: "replace" as const };
          }
          const source = yield* resolveRailwayServiceSource(news);
          if (source.mode === "main") {
            const hash = yield* hosted.hash({
              main: source.main,
              handler: news.handler,
              port: news.port,
              image: news.image,
              env: news.env,
              isExternal: news.isExternal,
              build: news.build,
              extraFiles: news.extraFiles,
            });
            if (hash !== output.code.hash) {
              return { action: "update" as const };
            }
          } else if (source.mode === "context") {
            const hash = yield* hashRailwayLocalContext(source);
            if (hash !== output.code.hash) {
              return { action: "update" as const };
            }
          }
          // A config file linked out of band (or since adoption) overrides
          // the declared settings until it is unlinked.
          if (news.configFile === null && output.configFile !== undefined) {
            return { action: "update" as const };
          }
          return undefined;
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const projectId =
            output?.projectId ?? (olds !== undefined ? projectIdOf(olds.project) : undefined);
          const environmentId =
            output?.environmentId ??
            (olds !== undefined
              ? (environmentIdOf(olds.environment) ?? environmentIdOf(olds.project))
              : undefined);
          const name = yield* resolveName(id, olds?.name, output?.name);
          const byId =
            output?.serviceId !== undefined && output.serviceId.length > 0
              ? yield* getById(output.serviceId)
              : undefined;
          const found =
            byId ?? (projectId !== undefined ? yield* findByName(projectId, name) : undefined);
          if (found === undefined) return undefined;
          const resolvedProjectId = projectIdOf(found) ?? projectId ?? "";
          const resolvedEnvId =
            environmentId ?? environmentIdOf(olds?.project) ?? output?.environmentId ?? "";
          const instance =
            resolvedEnvId.length > 0 ? yield* getInstance(resolvedEnvId, found.id) : undefined;
          // A recorded domain id is the ownership boundary. Refresh an owned
          // domain, but do not claim a generated domain found during adoption.
          const domain =
            output?.domainId !== undefined &&
            resolvedProjectId.length > 0 &&
            resolvedEnvId.length > 0
              ? yield* findServiceDomainById({
                  projectId: resolvedProjectId,
                  environmentId: resolvedEnvId,
                  serviceId: found.id,
                  domainId: output.domainId,
                })
              : undefined;
          const placement =
            resolvedEnvId.length > 0
              ? yield* readServicePlacement({
                  environmentId: resolvedEnvId,
                  projectId: resolvedProjectId,
                  serviceId: found.id,
                  legacy: instance?.region,
                })
              : undefined;
          const limits =
            resolvedEnvId.length > 0
              ? yield* readServiceLimits({
                  environmentId: resolvedEnvId,
                  projectId: resolvedProjectId,
                  serviceId: found.id,
                })
              : undefined;
          const builder = yield* readServiceBuilder({
            environmentId: resolvedEnvId,
            projectId: resolvedProjectId,
            serviceId: found.id,
          });
          const configFile = yield* readServiceConfigFile({
            environmentId: resolvedEnvId,
            projectId: resolvedProjectId,
            serviceId: found.id,
          });
          const ipv6Egress =
            resolvedEnvId.length > 0
              ? yield* readServiceIpv6Egress({
                  environmentId: resolvedEnvId,
                  projectId: resolvedProjectId,
                  serviceId: found.id,
                })
              : undefined;
          const imageUpdates = yield* readServiceImageUpdates({
            environmentId: resolvedEnvId,
            projectId: resolvedProjectId,
            serviceId: found.id,
          });
          const waitForChecks = yield* readServiceCheckSuites({
            environmentId: resolvedEnvId,
            projectId: resolvedProjectId,
            serviceId: found.id,
          });
          const attrs = toAttrs({
            service: found,
            instance,
            domain,
            projectId: resolvedProjectId,
            environmentId: resolvedEnvId,
            port: output?.port ?? olds?.port,
            codeHash: output?.code.hash ?? "",
            rpcToken: output?.rpcToken ?? "",
            region: placement?.region,
            replicas: placement?.replicas,
            limits,
            builder,
            configFile,
            ipv6Egress,
            imageUpdates,
            waitForChecks,
            // The fingerprint describes the service it was written to, not a
            // same-named one found in its place.
            registryCredentialsHash:
              found.id === output?.serviceId ? output.registryCredentialsHash : undefined,
          });
          if (output !== undefined) {
            // Keep the recorded ownership id even if the live list lags.
            // Wiping it makes `publicDomain: false` a no-op.
            if (domain === undefined && output.domainId !== undefined) {
              return {
                ...attrs,
                domainId: output.domainId,
                domain: output.domain,
                url: output.url,
              };
            }
            return attrs;
          }
          return matchesAlchemyPhysicalName(found.name) ? attrs : Unowned(attrs);
        }),

        list: Effect.fn(function* () {
          const projects = yield* ownedProjects();
          const rows = yield* Effect.forEach(projects, (project) =>
            listProjectServices(project.projectId).pipe(
              Effect.map((services) =>
                services
                  .filter((service) => matchesAlchemyPhysicalName(service.name))
                  .map((service) =>
                    toAttrs({
                      service,
                      instance: undefined,
                      domain: undefined,
                      projectId: project.projectId,
                      environmentId: project.environmentId,
                      port: undefined,
                      codeHash: "",
                      rpcToken: "",
                      region: undefined,
                      ipv6Egress: undefined,
                    }),
                  ),
              ),
            ),
          );
          return rows.flat();
        }),

        // Circular Service↔Function RPC binds `dnsName` / `port` / `rpcToken`.
        // Those are knowable from the physical name and props; the cloud
        // service is created in reconcile (and re-synced in converge).
        precreate: Effect.fn(function* ({ id, news }) {
          const name = yield* resolveName(
            id,
            typeof news.name === "string" ? news.name : undefined,
          );
          const port = typeof news.port === "number" ? news.port : DEFAULT_PORT;
          return {
            serviceId: "",
            name,
            projectId: "",
            environmentId: "",
            image: undefined,
            repo: undefined,
            healthcheckPath: undefined,
            healthcheckTimeout: undefined,
            replicas: undefined,
            limits: undefined,
            buildCommand: undefined,
            builder: undefined,
            startCommand: undefined,
            cronSchedule: undefined,
            rootDirectory: undefined,
            configFile: undefined,
            region: undefined,
            ipv6Egress: undefined,
            imageUpdates: undefined,
            waitForChecks: undefined,
            port,
            url: undefined,
            domain: undefined,
            dnsName: `${name}.railway.internal`,
            rpcToken: plainEnvValue(news.rpcToken) ?? "",
            domainId: undefined,
            deploymentId: undefined,
            code: { hash: "" },
          } satisfies Service["Attributes"];
        }),

        reconcile: Effect.fn(function* ({ id, news, olds, output, bindings, session }) {
          const props = news;
          const projectId = projectIdOf(props.project) ?? output?.projectId;
          if (projectId === undefined) {
            return yield* new ServiceProjectRequired({
              message: "Service requires a resolved Railway.Project",
            });
          }
          const environmentId =
            environmentIdOf(props.environment) ??
            environmentIdOf(props.project) ??
            output?.environmentId;
          if (environmentId === undefined) {
            return yield* new ServiceProjectRequired({
              message:
                "Service requires a Railway environment (pass environment or a Project with environmentId)",
            });
          }
          const name = yield* resolveName(id, props.name, output?.name);
          const source = yield* resolveRailwayServiceSource(props);
          // Image update policy belongs to `source.image`. `main`, `context`
          // and `repo` services have no image source to update, so fail
          // before any cloud call instead of writing a policy Railway ignores.
          if (props.imageUpdates !== undefined) {
            if (source.mode !== "image") {
              return yield* new ServiceSourceInvalid({
                message:
                  "Railway.Service `imageUpdates` applies only to a service that runs a public image (`image` without `main`, `context` or `repo`).",
              });
            }
            yield* validateImageUpdates(props.imageUpdates);
          }
          // "Wait for CI" gates GitHub deploys. `image`, `main` and `context`
          // services have none, so fail before any cloud call instead of
          // ignoring the prop.
          if (props.waitForChecks !== undefined && source.mode !== "repo") {
            return yield* new ServiceSourceInvalid({
              message:
                "Railway.Service `waitForChecks` applies only to a `repo` service (Wait for CI gates GitHub deploys).",
            });
          }
          // A Dockerfile path puts Railway in DOCKERFILE mode, so another
          // builder could never apply: fail before any cloud write.
          yield* validateServiceBuilder({
            builder: props.builder,
            dockerfilePath: props.dockerfilePath,
            context: source.mode === "context",
          });
          const hostedMain = source.mode === "main" ? source.main : undefined;
          const localContext: RailwayLocalContextSource | undefined =
            source.mode === "context" ? source : undefined;
          const bound = collectBindingState(bindings ?? []);
          yield* assertHostDisk({ name, mounts: bound.mounts });
          const port = hostedMain !== undefined ? (props.port ?? DEFAULT_PORT) : props.port;
          const rpcToken = plainEnvValue(props.rpcToken) ?? output?.rpcToken ?? "";
          const env = {
            ...bound.env,
            ...(hostedMain !== undefined ? hosted.alchemyEnv : {}),
            ...(port !== undefined ? { PORT: String(port) } : {}),
            ...toEnvRecord(props.env),
            // Only a hosted program has a token. Setting an empty one would
            // add a variable, and a redeploy, to a service that ignores it.
            ...(rpcToken.length > 0 ? { [RPC_TOKEN_ENV]: rpcToken } : {}),
          };

          let sourceImage: string | undefined;
          let sourceRepo: string | undefined;
          let localPrepared:
            | Effect.Success<ReturnType<typeof prepareRailwayLocalContext>>
            | undefined;
          let codeHash = output?.code.hash ?? "";
          let hashed:
            | {
                bundled: { files: ReadonlyArray<{ path: string; content: string | Uint8Array }> };
                dockerfile: string;
                codeHash: string;
                packageJson: string | undefined;
              }
            | undefined;
          if (source.mode === "main") {
            yield* (session?.note ?? ((_message: string) => Effect.void))(
              `Bundling ${id} program...`,
            );
            hashed = yield* hosted.computeCodeHash({
              main: source.main,
              handler: props.handler,
              port,
              image: props.image,
              env: props.env,
              isExternal: props.isExternal,
              build: props.build,
              extraFiles: props.extraFiles,
            });
            codeHash = hashed.codeHash;
          } else if (source.mode === "context") {
            localPrepared = yield* prepareRailwayLocalContext(source);
            codeHash = localPrepared.codeHash;
          } else if (source.mode === "image") {
            sourceImage = source.image;
          } else if (source.mode === "repo") {
            sourceRepo = source.repo;
          } else {
            // A later switch back to a managed upload must send the bundle
            // even if its hash matches the last pre-handoff deployment.
            codeHash = "";
          }

          let current: CloudService | undefined =
            output?.serviceId !== undefined && output.serviceId.length > 0
              ? yield* getById(output.serviceId)
              : undefined;
          if (current === undefined) {
            current = yield* findByName(projectId, name);
          }

          const initialSource =
            source.mode === "external"
              ? undefined
              : sourceRepo !== undefined
                ? { repo: sourceRepo }
                : { image: sourceImage ?? "hashicorp/http-echo" };
          const existed = current !== undefined;
          // The recorded fingerprint only describes the service it was written
          // to: a recreated or newly adopted service gets the credentials again.
          const registry = yield* registryCredentialsWrite(
            props.registryCredentials,
            current !== undefined && current.id === output?.serviceId
              ? output.registryCredentialsHash
              : undefined,
          );
          let registryWrite = registry.write;
          let createRejected: unknown;
          if (current === undefined) {
            const created = yield* serviceCreate({
              projectId,
              environmentId,
              name,
              ...(initialSource === undefined ? {} : { source: initialSource }),
              ...(registry.write !== undefined ? { registryCredentials: registry.write } : {}),
              ...(sourceRepo !== undefined && props.branch !== undefined
                ? { branch: props.branch }
                : {}),
            }).pipe(
              // A concurrent create of the same name; findByName picks it up.
              Effect.catchTag("RailwayValidationError", (error) =>
                Effect.sync(() => {
                  createRejected = error;
                  return undefined;
                }),
              ),
            );
            current = created ?? (yield* findByName(projectId, name));
            // serviceCreate already stored them; writing them again would
            // redeploy the new service.
            if (created !== undefined) registryWrite = undefined;
          }

          if (current === undefined || isGoneService(current)) {
            return yield* new ServiceNotCreated({
              resourceName: name,
              projectId,
              cause: createRejected,
            });
          }

          // The service instance must exist in this environment before a
          // domain can be generated (`railway domain` / Terraform both
          // operate on a live service instance). A fresh `serviceCreate`
          // instance lands asynchronously; an existing service may have
          // no instance in this environment yet.
          let instance = existed
            ? yield* ensureInstance({
                environmentId,
                serviceId: current.id,
                source: initialSource,
              })
            : source.mode === "external"
              ? yield* awaitInstance(environmentId, current.id, 10)
              : yield* waitForInstance(environmentId, current.id);

          if (source.mode === "external" && (instance?.source?.repo || instance?.source?.image)) {
            return yield* new ServiceSourceInvalid({
              message: "Disconnect the Railway image or repository before enabling externalDeploy.",
            });
          }
          if (current.name !== name) {
            current = yield* serviceUpdate(current.id, name);
          }

          const publicDomain = props.publicDomain !== false;
          // Adopting a service takes its generated domain with it, the way
          // adopting a Worker takes its workers.dev URL: reuse it instead of
          // minting a second hostname. Prefer the one `subdomain` names.
          let domainId = output?.domainId;
          if (publicDomain && domainId === undefined && olds === undefined && existed) {
            const live = yield* listServiceDomains(projectId, environmentId, current.id);
            const named =
              props.subdomain === undefined
                ? undefined
                : live.find((row) => row.domain.startsWith(`${props.subdomain}.`));
            domainId = (named ?? live[0])?.id;
          }
          let domain: ServiceDomainRecord | undefined;
          if (publicDomain) {
            // Railway's generated-domain API refuses a service that already
            // has PORT (or other env) set — it returns "please try again"
            // forever. Create the hostname on a bare service, then sync env.
            yield* (session?.note ?? ((_message: string) => Effect.void))(
              `Creating service domain for ${id}...`,
            );
            domain = yield* ensureServiceDomain({
              projectId,
              environmentId,
              serviceId: current.id,
              domainId: domainId ?? null,
            });
          } else {
            // Only the recorded generated domain belongs to this resource.
            // Adoption does not populate domainId/domain, so a foreign
            // domain stays. Null the environment-config key — GraphQL
            // delete alone is not enough; Railway recreates from config.
            yield* deleteOwnedServiceDomain({
              projectId,
              environmentId,
              serviceId: current.id,
              domainId: output?.domainId,
              domain: output?.domain,
            });
          }

          const attached = yield* listServiceVolumes(environmentId, projectId, current.id);
          yield* assertHostDisk({
            name,
            mounts: [
              ...bound.mounts,
              ...attached.map((row) => ({ volumeId: row.volumeId, path: row.mountPath })),
            ],
          });
          let needsDeploy = false;
          // An uploaded program (a local context or a hosted `main`) is what
          // runs: disconnect any image or repo source the service had, or
          // Railway keeps deploying that instead of the upload.
          const uploadSource = localContext !== undefined || hostedMain !== undefined;
          let localSourceChanged =
            uploadSource && (instance?.source?.repo != null || instance?.source?.image != null);

          if (localSourceChanged) {
            yield* serviceDisconnect(current.id);
            needsDeploy = true;
            instance = (yield* getInstance(environmentId, current.id)) ?? instance;
          }

          const leavingContext = olds?.context !== undefined && olds.context.length > 0;
          const clearsDockerfilePath =
            leavingContext &&
            (source.mode === "image" ||
              (source.mode === "repo" && props.dockerfilePath === undefined));
          const dockerfilePath =
            localPrepared?.dockerfilePath ?? (clearsDockerfilePath ? null : props.dockerfilePath);
          const instanceDelta = instanceSettingsDelta({
            instance,
            sourceImage,
            sourceRepo,
            registryCredentials: registryWrite,
            props: {
              ...props,
              dockerfilePath,
              // Effect-native images must answer HTTP before Railway
              // stamps SUCCESS — otherwise waitForDeploymentById returns
              // while `/up` is still building and public GET hangs.
              // Default `/health`, not `/`: user fetch handlers often 404
              // `/` (BucketApi) and Railway treats that as FAILED.
              healthcheckPath:
                props.healthcheckPath === null
                  ? null
                  : (props.healthcheckPath ??
                    props.healthcheck ??
                    (hostedMain !== undefined ? "/health" : undefined)),
              healthcheckTimeout:
                props.healthcheckTimeout ??
                (hostedMain !== undefined && props.healthcheckPath !== null ? 300 : undefined),
            },
          });
          if (instanceDelta !== undefined) {
            yield* withEnvironmentConfigLock(
              environmentId,
              serviceInstanceUpdate({
                environmentId,
                serviceId: current.id,
                input: instanceDelta,
              }),
            );
            needsDeploy = true;
            instance = (yield* getInstance(environmentId, current.id)) ?? instance;
          }

          // Pin `deploy.multiRegionConfig` before the build, then again after,
          // in case the deploy wrote the workspace default back.
          const serviceId = current.id;
          const placeRegion = () =>
            syncServicePlacement({
              environmentId,
              projectId,
              serviceId,
              region: props.region,
              replicas: props.replicas,
              legacy: instance?.region,
              fallbackReplicas: instance?.numReplicas,
            });
          let placement = yield* placeRegion();
          // A limits patch redeploys the service by itself.
          const limits = yield* syncServiceLimits({
            environmentId,
            projectId,
            serviceId,
            limits: props.limits,
          });
          const builderResult = yield* syncServiceBuilder({
            environmentId,
            projectId,
            serviceId,
            builder: props.builder,
            dockerfilePath,
          });
          // Only a source Railway builds from code picks up a new builder;
          // an image service would redeploy the same image.
          if (builderResult.changed && source.mode !== "image") needsDeploy = true;
          const configFileResult = yield* syncServiceConfigFile({
            environmentId,
            projectId,
            serviceId,
            configFile: props.configFile,
          });
          const configFile = configFileResult.configFile;
          if (configFileResult.changed) needsDeploy = true;
          const placeIpv6Egress = () =>
            syncServiceIpv6Egress({
              environmentId,
              projectId,
              serviceId,
              enabled: props.ipv6Egress,
            });
          let ipv6Egress = yield* placeIpv6Egress();
          let waitForChecks: boolean | undefined;

          if (sourceRepo !== undefined) {
            const branchChanged = yield* syncBranch({
              projectId,
              environmentId,
              serviceId: current.id,
              repo: sourceRepo,
              branch: props.branch,
            });
            if (branchChanged) needsDeploy = true;
            waitForChecks = yield* syncCheckSuites({
              environmentId,
              projectId,
              serviceId: current.id,
              waitForChecks: props.waitForChecks,
            });
          }

          if (uploadSource) {
            const triggersChanged = yield* clearDeploymentTriggers({
              projectId,
              environmentId,
              serviceId: current.id,
            });
            if (triggersChanged) {
              needsDeploy = true;
              localSourceChanged = true;
            }
          }

          yield* syncAutoUpdates({
            projectId,
            environmentId,
            serviceId: current.id,
            enabled: props.autoUpdates,
          });

          if (props.imageUpdates !== undefined) {
            yield* syncServiceImageUpdates({
              projectId,
              environmentId,
              serviceId: current.id,
              desired: props.imageUpdates,
            });
          }

          const envChanged = yield* syncEnv({
            projectId,
            environmentId,
            serviceId: current.id,
            desired: env,
          });
          if (envChanged) needsDeploy = true;

          if (publicDomain && (port !== undefined || props.subdomain !== undefined)) {
            domain = yield* ensureServiceDomain({
              projectId,
              environmentId,
              serviceId: current.id,
              domainId: domain?.id,
              targetPort: port,
              subdomain: props.subdomain,
            });
          }

          yield* syncMounts({
            environmentId,
            projectId,
            serviceId: current.id,
            mounts: bound.mounts,
          });

          const latestOk = deployReady(instance?.latestDeployment?.status);
          const shouldUpload =
            uploadSource && (codeHash !== output?.code.hash || !latestOk || localSourceChanged);

          if (shouldUpload) {
            const note = session?.note ?? ((_message: string) => Effect.void);
            yield* note(`Preparing ${id} build context...`);
            const tarball =
              localPrepared !== undefined
                ? yield* localPrepared.archive(current.id)
                : hostedMain !== undefined && hashed !== undefined
                  ? yield* hosted
                      .writeContext({
                        id,
                        props: {
                          main: hostedMain,
                          handler: props.handler,
                          port,
                          image: props.image,
                          env: props.env,
                          isExternal: props.isExternal,
                          build: props.build,
                          extraFiles: props.extraFiles,
                        },
                        hashed,
                      })
                      .pipe(Effect.flatMap(tarGzipDirectory))
                  : yield* new ServiceSourceInvalid({
                      message: "Railway.Service upload source was not prepared",
                    });
            yield* note(`Uploading ${id} build context to Railway...`);
            const uploaded = yield* uploadDeployTarball({
              projectId,
              environmentId,
              serviceId: current.id,
              tarball,
              message: `alchemy ${id} ${codeHash}`,
            });
            yield* note(`Queued Railway build ${uploaded.deploymentId}`);
            instance =
              (yield* waitForDeploymentById({
                deploymentId: uploaded.deploymentId,
                serviceId: current.id,
                environmentId,
              })) ?? instance;
          } else if (
            source.mode !== "external" &&
            !uploadSource &&
            (needsDeploy || instance?.latestDeployment == null)
          ) {
            yield* serviceInstanceDeploy(environmentId, current.id).pipe(
              Effect.catchTag("RailwayValidationError", () => Effect.void),
            );
            instance =
              sourceRepo !== undefined
                ? ((yield* getInstance(environmentId, current.id)) ?? instance)
                : ((yield* waitForDeployment(environmentId, current.id)) ?? instance);
          } else if (uploadSource && needsDeploy) {
            yield* serviceInstanceDeploy(environmentId, current.id).pipe(
              Effect.catchTag("RailwayValidationError", () => Effect.void),
            );
            instance = (yield* waitForDeployment(environmentId, current.id)) ?? instance;
          }

          placement = yield* placeRegion();
          ipv6Egress = yield* placeIpv6Egress();
          const imageUpdates = yield* readServiceImageUpdates({
            environmentId,
            projectId,
            serviceId,
          });
          waitForChecks ??= yield* readServiceCheckSuites({ environmentId, projectId, serviceId });

          return toAttrs({
            service: current,
            instance,
            domain,
            projectId,
            environmentId,
            port,
            codeHash,
            rpcToken,
            region: placement.region,
            replicas: placement.replicas,
            limits,
            builder: builderResult.builder,
            configFile,
            ipv6Egress,
            imageUpdates,
            waitForChecks,
            registryCredentialsHash: registry.hash,
          });
        }),

        delete: Effect.fn(function* ({ output }) {
          const serviceId = output.serviceId;
          if (serviceId.length === 0) return;
          const environmentId = output.environmentId.length > 0 ? output.environmentId : undefined;
          yield* serviceDelete(serviceId, environmentId).pipe(
            Effect.catchTag("RailwayNotFound", () => Effect.void),
          );
          // Other environments may still hold instances of this service, so
          // wait on this environment's instance rather than the service.
          yield* waitUntilDeleted(
            "Service",
            serviceId,
            environmentId !== undefined
              ? getInstance(environmentId, serviceId).pipe(
                  Effect.map((instance) => instance === undefined),
                )
              : getById(serviceId).pipe(Effect.map((service) => service === undefined)),
          );
        }),

        logs: ({ output, options }) => serviceLogs(output, options),
        tail: ({ output }) => serviceTail(output),
      });
    }),
  );
