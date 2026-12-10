import * as resourcemanager from "@distilled.cloud/gcp/cloudresourcemanager_v3";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { GcpEnvironment } from "../Environment.ts";
import { IamPolicyNotConverged, withIamPolicyWriter } from "../IamPolicy.ts";
import { inLookupProject } from "../internal/Lookup.ts";
import type { Providers } from "../Providers.ts";

/** Data Access audit log category. */
export type AuditLogType = "ADMIN_READ" | "DATA_READ" | "DATA_WRITE";

/** One log type and its optional exempted principals for an audited service. */
export type AuditLogConfig = {
  /** Type of Data Access operations to log (`ADMIN_READ`, `DATA_READ`, or `DATA_WRITE`). */
  logType: AuditLogType;
  /** Principals exempted from logging for this log type (e.g. `user:alice@example.com`). */
  exemptedMembers?: string[];
};

export type ProjectAuditConfigProps = {
  /**
   * Google Cloud service to enable Data Access audit logs for (e.g.
   * `storage.googleapis.com`, `secretmanager.googleapis.com`, or
   * `allServices`). Immutable — changing it replaces the resource.
   */
  service: string;
  /** Audit log types and optional per-type exempted principals. */
  auditLogConfigs: AuditLogConfig[];
  /**
   * Project id whose IAM policy holds this audit config. Immutable —
   * changing it replaces the resource.
   * @default the ambient GCP project
   */
  project?: string;
};

export type ProjectAuditConfig = Resource<
  "GCP.IAM.ProjectAuditConfig",
  ProjectAuditConfigProps,
  {
    /** Project id whose IAM policy holds this audit config. */
    project: string;
    /** Audited service name (e.g. `storage.googleapis.com` or `allServices`). */
    service: string;
    /** Normalized audit log configurations for `service`. */
    auditLogConfigs: AuditLogConfig[];
  },
  never,
  Providers,
  ProjectAuditConfigLookup
>;

/**
 * Props for {@link ProjectAuditConfig.lookup}: find a project audit config
 * this stack doesn't manage by service name, in the ambient project unless
 * `project` names another.
 */
export interface ProjectAuditConfigLookup {
  /** Service name (e.g. `storage.googleapis.com` or `allServices`). */
  service: string;
  /**
   * Project the audit config lives on.
   * @default the ambient GCP project
   */
  project?: string;
}

/**
 * Project-level Cloud Audit Data Access log configuration for one Google
 * Cloud service — the GCP analog of Terraform's `google_project_iam_audit_config`.
 *
 * Writes use `updateMask: "auditConfigs,etag"` so IAM role `bindings` are
 * never modified, and merge by `service` so audit configs for other services
 * are left alone. Writes to one project take turns with the stack's role
 * grants on it (`GCP.IAM.Member`), are retried on etag conflicts, and finish
 * once GCP reads the change back.
 *
 * An audit config has no ownership marker, so one that already exists for
 * the service when the stack first deploys is treated as someone else's:
 * the deploy fails unless you adopt it.
 *
 * ### Enabling Data Access audit logs
 * **Example:** Log all Data Access operations on Cloud Storage
 * ```typescript
 * yield* GCP.IAM.ProjectAuditConfig("StorageAudit", {
 *   service: "storage.googleapis.com",
 *   auditLogConfigs: [
 *     { logType: "ADMIN_READ" },
 *     { logType: "DATA_READ" },
 *     { logType: "DATA_WRITE" },
 *   ],
 * });
 * ```
 *
 * ### Taking over an existing audit config
 * **Example:** Manage an audit config set up outside Alchemy
 * ```typescript
 * yield* GCP.IAM.ProjectAuditConfig("StorageAudit", {
 *   service: "storage.googleapis.com",
 *   auditLogConfigs: [{ logType: "DATA_READ" }, { logType: "DATA_WRITE" }],
 * }).pipe(adopt(true));
 * ```
 *
 * ### Looking up an existing audit config
 * **Example:** Reference an existing project audit config
 * ```typescript
 * const config = GCP.IAM.ProjectAuditConfig.lookup({
 *   service: "storage.googleapis.com",
 * });
 * ```
 *
 * @resource
 * @category IAM
 */
export const ProjectAuditConfig = Resource<ProjectAuditConfig>("GCP.IAM.ProjectAuditConfig");

const VALID_LOG_TYPES = new Set<string>(["ADMIN_READ", "DATA_READ", "DATA_WRITE"]);

const projectResource = (project: string) =>
  project.startsWith("projects/") ? project : `projects/${project}`;

const projectIdOf = (project: string) =>
  project.startsWith("projects/") ? project.slice("projects/".length) : project;

const normalizeAuditLogConfigs = (configs: readonly AuditLogConfig[]): AuditLogConfig[] => {
  const byType = new Map<AuditLogType, Set<string>>();
  for (const item of configs) {
    let exempted = byType.get(item.logType);
    if (exempted === undefined) {
      exempted = new Set<string>();
      byType.set(item.logType, exempted);
    }
    for (const member of item.exemptedMembers ?? []) {
      exempted.add(member);
    }
  }
  return [...byType.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([logType, members]) => {
      const exemptedMembers = [...members].sort();
      return exemptedMembers.length > 0 ? { logType, exemptedMembers } : { logType };
    });
};

const toApiAuditConfig = (
  service: string,
  configs: readonly AuditLogConfig[],
): resourcemanager.AuditConfig => ({
  service,
  auditLogConfigs: normalizeAuditLogConfigs(configs).map((item) =>
    item.exemptedMembers && item.exemptedMembers.length > 0
      ? { logType: item.logType, exemptedMembers: [...item.exemptedMembers] }
      : { logType: item.logType },
  ),
});

const fromApiAuditConfig = (
  entry: resourcemanager.AuditConfig | undefined,
): AuditLogConfig[] | undefined => {
  if (entry === undefined || !entry.service) return undefined;
  const parsed: AuditLogConfig[] = [];
  for (const item of entry.auditLogConfigs ?? []) {
    if (item.logType && VALID_LOG_TYPES.has(item.logType)) {
      parsed.push(
        item.exemptedMembers && item.exemptedMembers.length > 0
          ? { logType: item.logType as AuditLogType, exemptedMembers: [...item.exemptedMembers] }
          : { logType: item.logType as AuditLogType },
      );
    }
  }
  return normalizeAuditLogConfigs(parsed);
};

const getProjectPolicy = (project: string) =>
  resourcemanager.getIamPolicyProjects({
    resource: projectResource(project),
    options: { requestedPolicyVersion: 3 },
  });

/** The normalized log configs `policy` holds for `service`, if it has an entry. */
const serviceConfigOf = (policy: resourcemanager.Policy, service: string) =>
  fromApiAuditConfig((policy.auditConfigs ?? []).find((entry) => entry.service === service));

const readServiceConfig = (project: string, service: string) =>
  getProjectPolicy(project).pipe(
    Effect.map((policy) => {
      const auditLogConfigs = serviceConfigOf(policy, service);
      if (auditLogConfigs === undefined || auditLogConfigs.length === 0) return undefined;
      return {
        project: projectIdOf(project),
        service,
        auditLogConfigs,
      };
    }),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

/**
 * Make the project's audit config for `service` hold exactly `desired`
 * (none: remove the entry). Only `auditConfigs` is written, under the
 * policy's etag, in turn with this process's role grants on the project;
 * a write from elsewhere surfaces as `Conflict` and is re-read. Returns once
 * GCP reads the change back.
 */
const writeServiceConfig = (
  project: string,
  service: string,
  desired: readonly AuditLogConfig[],
) => {
  const target = desired.length > 0 ? normalizeAuditLogConfigs(desired) : undefined;
  const matches = (policy: resourcemanager.Policy) =>
    JSON.stringify(serviceConfigOf(policy, service)) === JSON.stringify(target);
  const write = Effect.gen(function* () {
    const policy = yield* getProjectPolicy(project);
    if (matches(policy)) return;
    const next = (policy.auditConfigs ?? []).filter((entry) => entry.service !== service);
    if (target !== undefined) next.push(toApiAuditConfig(service, target));
    next.sort((left, right) => (left.service ?? "").localeCompare(right.service ?? ""));
    yield* resourcemanager.setIamPolicyProjects({
      resource: projectResource(project),
      policy: { ...policy, auditConfigs: next },
      updateMask: "auditConfigs,etag",
    });
  }).pipe(
    Effect.retry({
      while: (error) => error._tag === "Conflict",
      times: 6,
      schedule: Schedule.exponential("1 second"),
    }),
    withIamPolicyWriter("project", project),
  );
  const confirmed = getProjectPolicy(project).pipe(
    Effect.flatMap((policy) =>
      matches(policy)
        ? Effect.void
        : Effect.fail(new IamPolicyNotConverged({ resourceName: projectResource(project) })),
    ),
  );
  return write.pipe(
    Effect.andThen(confirmed),
    Effect.retry({
      while: (error) => error._tag === "GCP.IamPolicyNotConverged",
      times: 10,
      schedule: Schedule.spaced("2 seconds"),
    }),
  );
};

export const ProjectAuditConfigProvider = () =>
  Provider.succeed(ProjectAuditConfig, {
    stables: ["project", "service"],

    diff: Effect.fn(function* ({ news, olds, output }) {
      if (!isResolved(news)) return undefined;
      const env = yield* GcpEnvironment.current;
      const previousService = olds?.service ?? output?.service;
      const previousProject = projectIdOf(olds?.project ?? output?.project ?? env.project);
      const nextProject = projectIdOf(news.project ?? env.project);
      if (
        (previousService !== undefined && news.service !== previousService) ||
        previousProject !== nextProject
      ) {
        return { action: "replace" as const, deleteFirst: false };
      }
      if (
        olds !== undefined &&
        JSON.stringify(normalizeAuditLogConfigs(news.auditLogConfigs)) ===
          JSON.stringify(normalizeAuditLogConfigs(olds.auditLogConfigs))
      ) {
        return { action: "noop" as const };
      }
      return undefined;
    }),

    lookup: Effect.fn(function* ({ service }) {
      const env = yield* GcpEnvironment.current;
      return yield* readServiceConfig(env.project, service);
    }, inLookupProject),

    read: Effect.fn(function* ({ olds, output }) {
      const env = yield* GcpEnvironment.current;
      const service = output?.service ?? olds?.service;
      if (service === undefined) return undefined;
      const project = projectIdOf(output?.project ?? olds?.project ?? env.project);
      const attrs = yield* readServiceConfig(project, service);
      // An audit config carries no ownership marker: one that exists before
      // this stack ever wrote it belongs to someone else.
      return attrs === undefined || output !== undefined ? attrs : Unowned(attrs);
    }),

    reconcile: Effect.fn(function* ({ news }) {
      const env = yield* GcpEnvironment.current;
      const project = projectIdOf(news.project ?? env.project);
      yield* writeServiceConfig(project, news.service, news.auditLogConfigs);
      return {
        project,
        service: news.service,
        auditLogConfigs: normalizeAuditLogConfigs(news.auditLogConfigs),
      };
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* writeServiceConfig(projectIdOf(output.project), output.service, []).pipe(
        Effect.catchTag("NotFound", () => Effect.void),
      );
    }),
  });
