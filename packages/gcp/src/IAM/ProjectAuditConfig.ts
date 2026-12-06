import * as resourcemanager from "@distilled.cloud/gcp/cloudresourcemanager_v3";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import { GcpEnvironment } from "../Environment.ts";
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
 * are left alone. Concurrent writes to the same project are serialized in
 * process and retried on etag conflicts.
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

const projectWriters = new Map<string, Semaphore.Semaphore>();

const projectWriter = (project: string) => {
  const key = projectIdOf(project);
  let writer = projectWriters.get(key);
  if (writer === undefined) {
    writer = Semaphore.makeUnsafe(1);
    projectWriters.set(key, writer);
  }
  return writer;
};

const getProjectPolicy = (project: string) =>
  resourcemanager.getIamPolicyProjects({
    resource: projectResource(project),
    options: { requestedPolicyVersion: 3 },
  });

const retryOnConflict = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
) =>
  effect.pipe(
    Effect.retry({
      while: (error) => error._tag === "Conflict",
      times: 6,
      schedule: Schedule.exponential("1 second"),
    }),
  );

const readServiceConfig = (project: string, service: string) =>
  getProjectPolicy(project).pipe(
    Effect.map((policy) => {
      const entry = (policy.auditConfigs ?? []).find((item) => item.service === service);
      const auditLogConfigs = fromApiAuditConfig(entry);
      if (auditLogConfigs === undefined || auditLogConfigs.length === 0) return undefined;
      return {
        project: projectIdOf(project),
        service,
        auditLogConfigs,
      };
    }),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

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
      return yield* readServiceConfig(project, service);
    }),

    reconcile: Effect.fn(function* ({ news }) {
      const env = yield* GcpEnvironment.current;
      const project = projectIdOf(news.project ?? env.project);
      const normalized = normalizeAuditLogConfigs(news.auditLogConfigs);
      const writer = projectWriter(project);

      yield* writer.withPermit(
        retryOnConflict(
          Effect.gen(function* () {
            const policy = yield* getProjectPolicy(project);
            const existing = policy.auditConfigs ?? [];
            const current = fromApiAuditConfig(
              existing.find((entry) => entry.service === news.service),
            );
            if (current !== undefined && JSON.stringify(current) === JSON.stringify(normalized)) {
              return;
            }
            const preserved = existing.filter((entry) => entry.service !== news.service);
            const next =
              normalized.length > 0
                ? [...preserved, toApiAuditConfig(news.service, normalized)]
                : preserved;
            next.sort((left, right) => (left.service ?? "").localeCompare(right.service ?? ""));
            yield* resourcemanager.setIamPolicyProjects({
              resource: projectResource(project),
              policy: { ...policy, auditConfigs: next },
              updateMask: "auditConfigs,etag",
            });
          }),
        ),
      );

      return {
        project,
        service: news.service,
        auditLogConfigs: normalized,
      };
    }),

    delete: Effect.fn(function* ({ output }) {
      const project = projectIdOf(output.project);
      const writer = projectWriter(project);
      yield* writer.withPermit(
        retryOnConflict(
          Effect.gen(function* () {
            const policy = yield* getProjectPolicy(project);
            const existing = policy.auditConfigs ?? [];
            const next = existing.filter((entry) => entry.service !== output.service);
            if (next.length === existing.length) return;
            yield* resourcemanager.setIamPolicyProjects({
              resource: projectResource(project),
              policy: { ...policy, auditConfigs: next },
              updateMask: "auditConfigs,etag",
            });
          }),
        ).pipe(Effect.catchTag("NotFound", () => Effect.void)),
      );
    }),
  });
