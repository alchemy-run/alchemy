import * as resourcemanager from "@distilled.cloud/gcp/cloudresourcemanager_v3";
import * as sqladmin from "@distilled.cloud/gcp/sqladmin_v1";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { tagRecord } from "alchemy/Tags";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { GcpEnvironment } from "../Environment.ts";
import { int64Input, int64Strings } from "../internal/Int64.ts";
import { inLookupProject } from "../internal/Lookup.ts";
import {
  createInternalLabels,
  diffLabels,
  hasAlchemyLabels,
  stripInternalLabels,
  toLabels,
} from "../Labels.ts";
import type { Providers } from "../Providers.ts";
import { waitForSqlOperation } from "./operations.ts";

const DEFAULT_DATABASE_VERSION = "MYSQL_8_0";
const DEFAULT_TIER = "db-f1-micro";
const DEFAULT_EDITION = "ENTERPRISE";
const DEFAULT_AVAILABILITY = "ZONAL";
const DEFAULT_ACTIVATION = "ALWAYS";
const DEFAULT_DISK_TYPE = "PD_SSD";
const DEFAULT_DISK_SIZE_GB = 10;
const MAX_NAME_LENGTH = 63;
/**
 * Generated names stay short enough that the connection name
 * `{project}:{region}:{instance}` fits Cloud Run's 97-character limit for
 * Cloud SQL volumes (30-character project ids, 23-character regions).
 */
const GENERATED_NAME_MAX_LENGTH = 42;

export type DatabaseFlag = {
  /** Flag name (underscores, not hyphens). */
  name: string;
  /**
   * Flag value. Boolean flags use `on` / `off`. Omit for flags that take
   * no value.
   */
  value?: string;
};

export type IpConfiguration = {
  /**
   * Assign a public IPv4 address. Set `false` together with
   * `privateNetwork` for a private-IP-only instance.
   * @default true
   */
  ipv4Enabled?: boolean;
  /**
   * VPC network the instance gets a private IP on. Accepts a name
   * (`main`), a resource path (`projects/{project}/global/networks/{network}`),
   * or a Compute self-link. The network needs private services access: an
   * `INTERNAL` / `VPC_PEERING` `GCP.Compute.GlobalAddress` range and a
   * `GCP.ServiceNetworking.Connection` to it. Cloud SQL can move an instance
   * to another network but cannot remove private IP once set, so dropping
   * this prop leaves the observed network in place.
   */
  privateNetwork?: string;
  /**
   * Name of the allocated `VPC_PEERING` range to take the private IP from
   * (`google-managed-services-default`, or a `GlobalAddress`'s
   * `addressName`). When omitted, Cloud SQL picks any range reserved for
   * the connection.
   */
  allocatedIpRange?: string;
  /**
   * How SSL/TLS is enforced on database connections:
   * `ALLOW_UNENCRYPTED_AND_ENCRYPTED`, `ENCRYPTED_ONLY`, or
   * `TRUSTED_CLIENT_CERTIFICATE_REQUIRED` (client certificates from
   * `GCP.SQL.SslCert`). The legacy `requireSsl` flag is set to match.
   * @default Cloud SQL's default, `ALLOW_UNENCRYPTED_AND_ENCRYPTED`
   */
  sslMode?: sqladmin.IpConfigurationSslModeEnum | (string & {});
};

export type BackupSettings = {
  /**
   * Enable automated daily backups. MySQL also enables binary logs and
   * PostgreSQL point-in-time recovery when true.
   * @default false
   */
  enabled?: boolean;
  /**
   * Number of automated backups to retain (1–365).
   * @default 7
   */
  retainedBackups?: number;
  /**
   * Days of transaction logs kept for point-in-time restore (1–7 on
   * `ENTERPRISE`, up to 35 on `ENTERPRISE_PLUS`).
   * @default 7
   */
  transactionLogRetentionDays?: number;
  /**
   * Start of the daily backup window, UTC `HH:MM` (`03:00`).
   */
  startTime?: string;
  /**
   * Multi-region or region where automated backups are stored (`us`, `eu`,
   * `asia`, or a specific region).
   */
  location?: string;
};

export type InsightsConfig = {
  /** Enable Query Insights. */
  queryInsightsEnabled?: boolean;
  /**
   * Number of query execution plans captured per minute (0–20).
   * @default 5
   */
  queryPlansPerMinute?: number;
  /**
   * Maximum query length stored, in bytes (256–4500).
   * @default 1024
   */
  queryStringLength?: number;
  /** Record application tags from queries. */
  recordApplicationTags?: boolean;
  /** Record client IP addresses. */
  recordClientAddress?: boolean;
};

export type MaintenanceWindow = {
  /**
   * Day of week in UTC: `1` (Monday) to `7` (Sunday), or `0` to let
   * Google choose.
   * @default 0
   */
  day?: number;
  /** Hour of day in UTC (`0`–`23`). */
  hour?: number;
  /**
   * Maintenance release track (`canary`, `stable`, or `week5`).
   * @default "stable"
   */
  updateTrack?: sqladmin.MaintenanceWindowUpdateTrackEnum | (string & {});
};

export type PasswordValidationPolicy = {
  /** Enable the password validation policy. */
  enablePasswordPolicy?: boolean;
  /** Minimum password length. */
  minLength?: number;
  /** Password complexity (`COMPLEXITY_DEFAULT` or `COMPLEXITY_UNSPECIFIED`). */
  complexity?: sqladmin.PasswordValidationPolicyComplexityEnum | (string & {});
  /** Number of previous passwords that cannot be reused. */
  reuseInterval?: number;
  /** Disallow the username as a substring of the password. */
  disallowUsernameSubstring?: boolean;
  /** Minimum interval between password changes (PostgreSQL only, e.g. `"86400s"`). */
  passwordChangeInterval?: string;
};

export type FinalBackupConfig = {
  /** Take a final backup when the instance is deleted. */
  enabled?: boolean;
  /** Days to retain the final backup after instance deletion. */
  retentionDays?: number;
};

export type InstanceProps = {
  /**
   * Cloud SQL instance id (the `{instance}` segment of
   * `projects/{project}/instances/{instance}`). If omitted, a unique name
   * is generated from the stack, stage, and logical id. Must start with a
   * letter, contain only lowercase letters, numbers, and hyphens, and not
   * end with a hyphen (1–98 characters). Immutable — changing it replaces
   * the instance.
   */
  instanceName?: string;
  /**
   * Region (`us-central1`, `us-east1`, …). Immutable — changing it
   * replaces the instance. `US-CENTRAL1` is accepted and normalized to
   * `us-central1`.
   * @default the stack's GCP region (`GCP.region`, else the profile region, else `us-central1`)
   */
  region?: string;
  /**
   * Database engine and major version (`MYSQL_8_0`, `POSTGRES_15`, …).
   * Changing the version within the same engine (`POSTGRES_16` →
   * `POSTGRES_17`) runs an in-place major version upgrade. Changing the
   * engine (`MYSQL_8_0` → `POSTGRES_17`) replaces the instance.
   * @default "MYSQL_8_0"
   */
  databaseVersion?: sqladmin.DatabaseInstanceDatabaseVersionEnum | (string & {});
  /**
   * Machine type (`db-f1-micro`, `db-custom-1-3840`, …). Changing it
   * restarts the instance.
   * @default "db-f1-micro"
   */
  tier?: string;
  /**
   * Edition (`ENTERPRISE`, `ENTERPRISE_PLUS`, `DEVELOPER`).
   * @default "ENTERPRISE"
   */
  edition?: sqladmin.SettingsEditionEnum | (string & {});
  /**
   * User labels. Alchemy ownership labels are merged in automatically
   * onto `settings.userLabels`.
   */
  labels?: Record<string, string>;
  /**
   * Preferred Compute Engine zone (`us-central1-a`). Changing it may
   * restart the instance.
   */
  zone?: string;
  /**
   * High-availability type. `REGIONAL` requires backups.
   * @default "ZONAL"
   */
  availabilityType?: sqladmin.SettingsAvailabilityTypeEnum | (string & {});
  /**
   * When the instance is activated. `NEVER` stops it.
   * @default "ALWAYS"
   */
  activationPolicy?: sqladmin.SettingsActivationPolicyEnum | (string & {});
  /**
   * Data disk size in GiB. Minimum 10. May only increase after create.
   * @default 10
   */
  dataDiskSizeGb?: number;
  /**
   * Data disk type (`PD_SSD`, `PD_HDD`).
   * @default "PD_SSD"
   */
  dataDiskType?: sqladmin.SettingsDataDiskTypeEnum | (string & {});
  /**
   * Public IP, private IP, and SSL settings. Fields left unset keep their
   * observed values.
   */
  ipConfiguration?: IpConfiguration;
  /**
   * Automated backup settings. Fields left unset keep their observed
   * values.
   */
  backup?: BackupSettings;
  /**
   * Query Insights configuration. Fields left unset keep their observed
   * values.
   */
  insightsConfig?: InsightsConfig;
  /**
   * Maintenance window and release track. Fields left unset keep their
   * observed values.
   */
  maintenanceWindow?: MaintenanceWindow;
  /**
   * Instance-level password validation policy. Fields left unset keep their
   * observed values.
   */
  passwordValidationPolicy?: PasswordValidationPolicy;
  /**
   * Retain automated and on-demand backups after the instance is deleted.
   * Omit to leave unmanaged.
   */
  retainBackupsOnDelete?: boolean;
  /**
   * Final backup taken when the instance is deleted. Omit to leave unmanaged.
   */
  finalBackupConfig?: FinalBackupConfig;
  /**
   * Grow the data disk automatically when it nears capacity. A grown disk
   * cannot shrink back.
   * @default false
   */
  storageAutoResize?: boolean;
  /**
   * Protect against accidental instance deletion. While enabled, destroy
   * and replacement fail with `InstanceDeletionProtected`; set it to
   * `false` and deploy before removing the instance.
   * @default false
   */
  deletionProtectionEnabled?: boolean;
  /**
   * Require every connection to go through a Cloud SQL connector (the
   * Auth Proxy or a language connector). `REQUIRED` rejects direct
   * connections to the instance IP; `NOT_REQUIRED` allows both.
   * @default unset — Cloud SQL's default (`NOT_REQUIRED`) on create; the observed setting is left alone
   */
  connectorEnforcement?: sqladmin.SettingsConnectorEnforcementEnum | (string & {});
  /**
   * Database flags passed at instance startup.
   */
  databaseFlags?: DatabaseFlag[];
  /**
   * Allow Cloud SQL `instances.executeSql`. Required for `ExecuteSql`.
   * @default false
   */
  dataApiAccess?: boolean;
  /**
   * Initial root password. Create-only. Required to connect to
   * PostgreSQL.
   */
  rootPassword?: Redacted.Redacted<string>;
};

export type Instance = Resource<
  "GCP.SQL.Instance",
  InstanceProps,
  {
    /** Cloud SQL instance id. */
    instanceName: string;
    /** Project id. */
    project: string;
    /** Region (`us-central1`, …). */
    region: string;
    /** Database engine and version. */
    databaseVersion: string | undefined;
    /** Machine type. */
    tier: string | undefined;
    /** Edition (`ENTERPRISE`, …). */
    edition: string | undefined;
    /** User labels (Alchemy ownership labels stripped). */
    labels: Record<string, string>;
    /** Connection name `project:region:instance`. */
    connectionName: string | undefined;
    /** Preferred / current GCE zone. */
    gceZone: string | undefined;
    /** Public IPv4, if any. */
    ipAddress: string | undefined;
    /** Private IP on `privateNetwork`, if any. */
    privateIpAddress: string | undefined;
    /** Whether public IPv4 is enabled. */
    ipv4Enabled: boolean;
    /** VPC network path of the private IP, if any. */
    privateNetwork: string | undefined;
    /** SSL/TLS enforcement mode. */
    sslMode: string | undefined;
    /** Whether deletion protection is enabled. */
    deletionProtectionEnabled: boolean;
    /** Connector enforcement (`REQUIRED`, `NOT_REQUIRED`). */
    connectorEnforcement: string | undefined;
    /** Activation policy (`ALWAYS`, `NEVER`, …). */
    activationPolicy: string | undefined;
    /** Availability type (`ZONAL`, `REGIONAL`). */
    availabilityType: string | undefined;
    /** Data disk size in GiB. */
    dataDiskSizeGb: number | undefined;
    /** Whether automated backups are enabled. */
    backupEnabled: boolean;
    /** Multi-region or region where automated backups are stored. */
    backupLocation: string | undefined;
    /** Number of automated backups retained. */
    retainedBackups: number | undefined;
    /** Days of transaction logs retained for point-in-time restore. */
    transactionLogRetentionDays: number | undefined;
    /** Query Insights configuration, if reported. */
    insightsConfig: InsightsConfig | undefined;
    /** Maintenance window configuration, if reported. */
    maintenanceWindow: MaintenanceWindow | undefined;
    /** Password validation policy, if reported. */
    passwordValidationPolicy: PasswordValidationPolicy | undefined;
    /** Whether backups are retained after instance deletion. */
    retainBackupsOnDelete: boolean;
    /** Final backup configuration on instance deletion, if reported. */
    finalBackupConfig: FinalBackupConfig | undefined;
    /** Whether the data disk grows automatically. */
    storageAutoResize: boolean;
    /** Service account email used by the instance. */
    serviceAccountEmailAddress: string | undefined;
    /**
     * PEM of the instance's current server CA certificate, for clients
     * that verify the server (`sslmode=verify-ca`). `undefined` when
     * Cloud SQL does not report one.
     */
    serverCaCert: string | undefined;
    /** SQL Admin self-link. */
    selfLink: string | undefined;
    /** RFC3339 creation timestamp. */
    createTime: string | undefined;
  },
  never,
  Providers,
  InstanceLookup
>;

/**
 * Props for {@link Instance.lookup}: find an instance this stack doesn't
 * manage by its identifiers, in the ambient project unless `project` names
 * another.
 */
export interface InstanceLookup {
  /**
   * Cloud SQL instance id (the `{instance}` segment of
   * `projects/{project}/instances/{instance}`). Must start with a letter,
   * contain only lowercase letters, numbers, and hyphens, and not end with
   * a hyphen (1–98 characters).
   */
  instanceName: string;
  /**
   * Project the resource lives in.
   * @default the ambient GCP project
   */
  project?: string;
}

/**
 * A Cloud SQL database instance.
 *
 * Changing `instanceName`, `region`, or the `databaseVersion` engine
 * replaces the instance; a major version upgrade within the same engine
 * runs in place. Provisioning typically takes several minutes (often 5–15).
 *
 * ### Creating an Instance
 * **Example:** Generated name, MySQL 8.0 shared-core
 * ```typescript
 * const db = yield* GCP.SQL.Instance("AppDb", {});
 * ```
 *
 * **Example:** Explicit name, labels, and backups off
 * ```typescript
 * const db = yield* GCP.SQL.Instance("AppDb", {
 *   instanceName: "app-db",
 *   region: "us-central1",
 *   databaseVersion: "MYSQL_8_0",
 *   tier: "db-f1-micro",
 *   labels: { env: "prod" },
 *   backup: { enabled: false },
 *   deletionProtectionEnabled: false,
 * });
 * ```
 *
 * ### PostgreSQL
 * **Example:** Postgres 15 with a root password
 * ```typescript
 * const db = yield* GCP.SQL.Instance("AppDb", {
 *   databaseVersion: "POSTGRES_15",
 *   rootPassword: "change-me",
 *   tier: "db-f1-micro",
 * });
 * ```
 *
 * ### Private IP and SSL
 * **Example:** Private-IP-only Postgres over private services access
 * ```typescript
 * const network = yield* GCP.Compute.Network("Vpc", {
 *   autoCreateSubnetworks: false,
 * });
 * const range = yield* GCP.Compute.GlobalAddress("PsaRange", {
 *   addressType: "INTERNAL",
 *   purpose: "VPC_PEERING",
 *   network: network.selfLink,
 *   prefixLength: 20,
 * });
 * const psa = yield* GCP.ServiceNetworking.Connection("Psa", {
 *   network: network.networkName,
 *   reservedPeeringRanges: [range.addressName],
 * });
 * const db = yield* GCP.SQL.Instance("Control", {
 *   databaseVersion: "POSTGRES_17",
 *   tier: "db-custom-2-8192",
 *   ipConfiguration: {
 *     ipv4Enabled: false,
 *     privateNetwork: psa.network,
 *     sslMode: "ENCRYPTED_ONLY",
 *   },
 * });
 * // db.privateIpAddress is reachable from inside the VPC
 * ```
 *
 * **Example:** Verify the server certificate from a client
 * ```typescript
 * const db = yield* GCP.SQL.Instance("Control", {
 *   databaseVersion: "POSTGRES_17",
 *   ipConfiguration: { sslMode: "ENCRYPTED_ONLY" },
 * });
 * // db.serverCaCert is the PEM to trust with sslmode=verify-ca
 * ```
 *
 * **Example:** Only accept connections through the Cloud SQL connectors
 * ```typescript
 * const db = yield* GCP.SQL.Instance("Control", {
 *   databaseVersion: "POSTGRES_17",
 *   connectorEnforcement: "REQUIRED",
 * });
 * ```
 *
 * ### Backups and Storage
 * **Example:** Retained backups, PITR log retention, and disk auto-resize
 * ```typescript
 * const db = yield* GCP.SQL.Instance("AppDb", {
 *   databaseVersion: "POSTGRES_17",
 *   backup: {
 *     enabled: true,
 *     retainedBackups: 14,
 *     transactionLogRetentionDays: 7,
 *     startTime: "03:00",
 *   },
 *   storageAutoResize: true,
 * });
 * ```
 *
 * **Example:** Backups stored in the EU, kept after the instance is deleted
 * ```typescript
 * const db = yield* GCP.SQL.Instance("AppDb", {
 *   databaseVersion: "POSTGRES_17",
 *   backup: { enabled: true, location: "eu", retainedBackups: 7 },
 *   retainBackupsOnDelete: true,
 *   finalBackupConfig: { enabled: true, retentionDays: 30 },
 * });
 * ```
 *
 * ### Maintenance, Query Insights, and Password Policy
 * Each setting is managed only when set; fields left out of a struct keep
 * the values the instance already has.
 *
 * **Example:** Sunday-night maintenance, Query Insights, and a password policy
 * ```typescript
 * const db = yield* GCP.SQL.Instance("AppDb", {
 *   databaseVersion: "POSTGRES_17",
 *   maintenanceWindow: { day: 7, hour: 2, updateTrack: "stable" },
 *   insightsConfig: {
 *     queryInsightsEnabled: true,
 *     queryPlansPerMinute: 5,
 *     queryStringLength: 1024,
 *   },
 *   passwordValidationPolicy: {
 *     enablePasswordPolicy: true,
 *     minLength: 16,
 *     complexity: "COMPLEXITY_DEFAULT",
 *     disallowUsernameSubstring: true,
 *   },
 * });
 * ```
 *
 * ### Looking up an existing instance
 * `Instance.lookup` references an instance Alchemy doesn't manage (created
 * in the console or by another stack). It is read during plan/deploy, never
 * created, updated or deleted, and binds like a declared instance.
 *
 * **Example:** Reference an existing instance
 * ```typescript
 * const instance = GCP.SQL.Instance.lookup({ instanceName: "my-instance" });
 * ```
 *
 * @resource
 * @category SQL
 */
export const Instance = Resource<Instance>("GCP.SQL.Instance");

export class InstanceNotResolved extends Data.TaggedError("GCP.SQL.InstanceNotResolved")<{
  instanceName: string;
  project: string;
}> {}

export class InstanceNotReady extends Data.TaggedError("GCP.SQL.InstanceNotReady")<{
  instanceName: string;
  state: string;
}> {}

export class InstanceFailed extends Data.TaggedError("GCP.SQL.InstanceFailed")<{
  instanceName: string;
  state: string;
}> {}

export class InstanceStillExists extends Data.TaggedError("GCP.SQL.InstanceStillExists")<{
  instanceName: string;
}> {}

export class InstanceDeletionProtected extends Data.TaggedError(
  "GCP.SQL.InstanceDeletionProtected",
)<{
  instanceName: string;
}> {}

const lastSegment = (value: string | undefined): string => {
  if (value === undefined || value.length === 0) return "";
  const trimmed = value.replace(/\/+$/, "");
  const parts = trimmed.split("/");
  return parts[parts.length - 1] ?? value;
};

const normalizeRegion = (region: string | undefined, defaultRegion: string) =>
  lastSegment(region ?? defaultRegion).toLowerCase();

const normalizeVersion = (version: string | undefined) =>
  (version ?? DEFAULT_DATABASE_VERSION).toUpperCase();

const engineOf = (version: string) => version.split("_")[0];

const normalizeTier = (tier: string | undefined) => tier ?? DEFAULT_TIER;

const normalizeEdition = (edition: string | undefined) =>
  (edition ?? DEFAULT_EDITION).toUpperCase();

const normalizeAvailability = (value: string | undefined) =>
  (value ?? DEFAULT_AVAILABILITY).toUpperCase();

const normalizeActivation = (value: string | undefined) =>
  (value ?? DEFAULT_ACTIVATION).toUpperCase();

const normalizeDiskType = (value: string | undefined) => (value ?? DEFAULT_DISK_TYPE).toUpperCase();

const isMysql = (version: string) => version.toUpperCase().startsWith("MYSQL_");

const isPostgres = (version: string) => version.toUpperCase().startsWith("POSTGRES_");

const rfc1035 = (name: string): string => {
  let next = name
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!/^[a-z]/.test(next)) next = `s${next}`;
  next = next.slice(0, MAX_NAME_LENGTH).replace(/-+$/g, "");
  if (next.length === 0) return "instance";
  if (!/[a-z0-9]$/.test(next)) next = `${next.slice(0, MAX_NAME_LENGTH - 1)}0`;
  return next.slice(0, MAX_NAME_LENGTH);
};

const userLabels = (
  labels: Record<string, string | undefined> | null | undefined,
): Record<string, string> => stripInternalLabels(tagRecord(labels));

const toName = (id: string, name: string | undefined, existing?: string) =>
  Effect.gen(function* () {
    return (
      name ??
      existing ??
      rfc1035(
        yield* createPhysicalName({
          id,
          maxLength: GENERATED_NAME_MAX_LENGTH,
          lowercase: true,
        }),
      )
    );
  });

const flagsKey = (flags: sqladmin.DatabaseFlagsList | undefined) =>
  JSON.stringify([...(flags ?? [])].map((flag) => `${flag.name ?? ""}=${flag.value ?? ""}`).sort());

const diskSizeOf = (value: string | number | undefined) => {
  if (value === undefined) return undefined;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

const primaryIp = (instance: sqladmin.DatabaseInstance) =>
  instance.ipAddresses?.find((item) => item.type === "PRIMARY")?.ipAddress;

const privateIp = (instance: sqladmin.DatabaseInstance) =>
  instance.ipAddresses?.find((item) => item.type === "PRIVATE")?.ipAddress;

/**
 * Normalize a network name, path, or self-link to
 * `projects/{projectId}/global/networks/{network}`. Cloud SQL rejects a
 * project number, which Service Networking paths carry, so a numeric
 * project is resolved to its id.
 */
const resolveNetworkPath = Effect.fn(function* (value: string | undefined, project: string) {
  if (value === undefined || value.length === 0) return undefined;
  const match = /projects\/([^/]+)\/global\/networks\/([^/]+)/.exec(value);
  if (!match) return `projects/${project}/global/networks/${lastSegment(value)}`;
  const [, owner, network] = match;
  if (!/^\d+$/.test(owner)) return `projects/${owner}/global/networks/${network}`;
  const resolved = yield* resourcemanager.getProjects({ name: `projects/${owner}` });
  return `projects/${resolved.projectId ?? project}/global/networks/${network}`;
});

/** `requireSsl` must pair with `sslMode` (only certificate-required, or SQL Server encrypted-only, is true). */
const requireSslOf = (sslMode: string, version: string) =>
  sslMode === "TRUSTED_CLIENT_CERTIFICATE_REQUIRED" ||
  (sslMode === "ENCRYPTED_ONLY" && version.toUpperCase().startsWith("SQLSERVER_"));

const toInsightsConfig = (
  insights: sqladmin.InsightsConfig | undefined,
): InsightsConfig | undefined => {
  if (insights === undefined) return undefined;
  return {
    queryInsightsEnabled: insights.queryInsightsEnabled === true,
    queryPlansPerMinute: insights.queryPlansPerMinute,
    queryStringLength: insights.queryStringLength,
    recordApplicationTags: insights.recordApplicationTags === true,
    recordClientAddress: insights.recordClientAddress === true,
  };
};

const toMaintenanceWindow = (
  window: sqladmin.MaintenanceWindow | undefined,
): MaintenanceWindow | undefined => {
  if (window === undefined) return undefined;
  return {
    day: window.day,
    hour: window.hour,
    updateTrack: window.updateTrack,
  };
};

const toPasswordValidationPolicy = (
  policy: sqladmin.PasswordValidationPolicy | undefined,
): PasswordValidationPolicy | undefined => {
  if (policy === undefined) return undefined;
  return {
    enablePasswordPolicy: policy.enablePasswordPolicy === true,
    minLength: policy.minLength,
    complexity: policy.complexity,
    reuseInterval: policy.reuseInterval,
    disallowUsernameSubstring: policy.disallowUsernameSubstring === true,
    passwordChangeInterval: policy.passwordChangeInterval,
  };
};

const toFinalBackupConfig = (
  config: sqladmin.FinalBackupConfig | undefined,
): FinalBackupConfig | undefined => {
  if (config === undefined) return undefined;
  return {
    enabled: config.enabled === true,
    retentionDays: config.retentionDays,
  };
};

const insightsChanged = (
  desired: InsightsConfig | undefined,
  observed: sqladmin.InsightsConfig | undefined,
): boolean => {
  if (desired === undefined) return false;
  return (
    (desired.queryInsightsEnabled !== undefined &&
      desired.queryInsightsEnabled !== (observed?.queryInsightsEnabled === true)) ||
    (desired.queryPlansPerMinute !== undefined &&
      desired.queryPlansPerMinute !== (observed?.queryPlansPerMinute ?? 0)) ||
    (desired.queryStringLength !== undefined &&
      desired.queryStringLength !== (observed?.queryStringLength ?? 0)) ||
    (desired.recordApplicationTags !== undefined &&
      desired.recordApplicationTags !== (observed?.recordApplicationTags === true)) ||
    (desired.recordClientAddress !== undefined &&
      desired.recordClientAddress !== (observed?.recordClientAddress === true))
  );
};

const maintenanceWindowChanged = (
  desired: MaintenanceWindow | undefined,
  observed: sqladmin.MaintenanceWindow | undefined,
): boolean => {
  if (desired === undefined) return false;
  return (
    (desired.day !== undefined && desired.day !== (observed?.day ?? 0)) ||
    (desired.hour !== undefined && desired.hour !== (observed?.hour ?? 0)) ||
    (desired.updateTrack !== undefined && desired.updateTrack !== (observed?.updateTrack ?? ""))
  );
};

const passwordPolicyChanged = (
  desired: PasswordValidationPolicy | undefined,
  observed: sqladmin.PasswordValidationPolicy | undefined,
): boolean => {
  if (desired === undefined) return false;
  return (
    (desired.enablePasswordPolicy !== undefined &&
      desired.enablePasswordPolicy !== (observed?.enablePasswordPolicy === true)) ||
    (desired.minLength !== undefined && desired.minLength !== (observed?.minLength ?? 0)) ||
    (desired.complexity !== undefined &&
      desired.complexity !== (observed?.complexity ?? "COMPLEXITY_UNSPECIFIED")) ||
    (desired.reuseInterval !== undefined &&
      desired.reuseInterval !== (observed?.reuseInterval ?? 0)) ||
    (desired.disallowUsernameSubstring !== undefined &&
      desired.disallowUsernameSubstring !== (observed?.disallowUsernameSubstring === true)) ||
    (desired.passwordChangeInterval !== undefined &&
      desired.passwordChangeInterval !== (observed?.passwordChangeInterval ?? ""))
  );
};

const finalBackupChanged = (
  desired: FinalBackupConfig | undefined,
  observed: sqladmin.FinalBackupConfig | undefined,
): boolean => {
  if (desired === undefined) return false;
  return (
    (desired.enabled !== undefined && desired.enabled !== (observed?.enabled === true)) ||
    (desired.retentionDays !== undefined &&
      desired.retentionDays !== (observed?.retentionDays ?? 0))
  );
};

const toAttrs = (instance: sqladmin.DatabaseInstance, project: string, defaultRegion: string) => {
  const settings = instance.settings;
  return {
    instanceName: instance.name ?? "",
    project: instance.project ?? project,
    region: normalizeRegion(instance.region, defaultRegion),
    databaseVersion: instance.databaseVersion,
    tier: settings?.tier,
    edition: settings?.edition,
    labels: userLabels(settings?.userLabels),
    connectionName: instance.connectionName,
    gceZone: instance.gceZone ?? settings?.locationPreference?.zone,
    ipAddress: primaryIp(instance),
    privateIpAddress: privateIp(instance),
    ipv4Enabled: settings?.ipConfiguration?.ipv4Enabled !== false,
    privateNetwork: settings?.ipConfiguration?.privateNetwork,
    sslMode: settings?.ipConfiguration?.sslMode,
    deletionProtectionEnabled: settings?.deletionProtectionEnabled === true,
    connectorEnforcement: settings?.connectorEnforcement,
    activationPolicy: settings?.activationPolicy,
    availabilityType: settings?.availabilityType,
    dataDiskSizeGb: diskSizeOf(int64Strings(settings?.dataDiskSizeGb)),
    backupEnabled: settings?.backupConfiguration?.enabled === true,
    backupLocation: settings?.backupConfiguration?.location,
    retainedBackups: settings?.backupConfiguration?.backupRetentionSettings?.retainedBackups,
    transactionLogRetentionDays: settings?.backupConfiguration?.transactionLogRetentionDays,
    insightsConfig: toInsightsConfig(settings?.insightsConfig),
    maintenanceWindow: toMaintenanceWindow(settings?.maintenanceWindow),
    passwordValidationPolicy: toPasswordValidationPolicy(settings?.passwordValidationPolicy),
    retainBackupsOnDelete: settings?.retainBackupsOnDelete === true,
    finalBackupConfig: toFinalBackupConfig(settings?.finalBackupConfig),
    storageAutoResize: settings?.storageAutoResize === true,
    serviceAccountEmailAddress: instance.serviceAccountEmailAddress,
    serverCaCert: instance.serverCaCert?.cert,
    selfLink: instance.selfLink,
    createTime: instance.createTime,
  };
};

const getByName = (project: string, instance: string) =>
  sqladmin
    .getInstances({ project, instance })
    .pipe(Effect.catchTag("NotFound", () => Effect.undefined));

/**
 * Instance create, patch, and delete operations routinely run 5–15
 * minutes; poll every 10s for up to 20 minutes.
 */
const LONG_OPERATION_POLL = {
  times: 120,
  schedule: Schedule.spaced("10 seconds"),
};

const waitForOperation = (project: string, operation: sqladmin.Operation) =>
  waitForSqlOperation(project, operation, {
    budget: "30 minutes",
    notFoundOk: true,
  });

const waitUntilExists = (project: string, instanceName: string) =>
  getByName(project, instanceName).pipe(
    Effect.flatMap((instance) =>
      instance
        ? Effect.succeed(instance)
        : Effect.fail(new InstanceNotResolved({ instanceName, project })),
    ),
    Effect.retry({
      while: (error) => error._tag === "GCP.SQL.InstanceNotResolved",
      times: 8,
      schedule: Schedule.spaced("2 seconds"),
    }),
  );

const waitUntilRunnable = (project: string, instanceName: string) =>
  getByName(project, instanceName).pipe(
    Effect.filterOrFail(
      (instance): instance is sqladmin.DatabaseInstance => instance !== undefined,
      () => new InstanceNotResolved({ instanceName, project }),
    ),
    Effect.filterOrFail(
      (instance) => {
        const state = instance.state ?? "SQL_INSTANCE_STATE_UNSPECIFIED";
        return state === "RUNNABLE" || state === "SUSPENDED";
      },
      (instance) => {
        const state = instance.state ?? "SQL_INSTANCE_STATE_UNSPECIFIED";
        return state === "FAILED"
          ? new InstanceFailed({ instanceName, state })
          : new InstanceNotReady({ instanceName, state });
      },
    ),
    Effect.retry({
      while: (error) =>
        error._tag === "GCP.SQL.InstanceNotReady" || error._tag === "GCP.SQL.InstanceNotResolved",
      ...LONG_OPERATION_POLL,
    }),
  );

const waitUntilGone = (project: string, instanceName: string) =>
  getByName(project, instanceName).pipe(
    Effect.flatMap((instance) =>
      instance === undefined ? Effect.void : Effect.fail(new InstanceStillExists({ instanceName })),
    ),
    Effect.retry({
      while: (error) => error._tag === "GCP.SQL.InstanceStillExists",
      ...LONG_OPERATION_POLL,
    }),
  );

const backupConfiguration = (
  enabled: boolean,
  version: string,
  backup: BackupSettings | undefined,
): sqladmin.BackupConfiguration => ({
  enabled,
  binaryLogEnabled: enabled && isMysql(version),
  pointInTimeRecoveryEnabled: enabled && isPostgres(version),
  backupRetentionSettings:
    backup?.retainedBackups !== undefined
      ? { retentionUnit: "COUNT", retainedBackups: backup.retainedBackups }
      : undefined,
  transactionLogRetentionDays: backup?.transactionLogRetentionDays,
  startTime: backup?.startTime,
  location: backup?.location,
});

const ipConfigurationOf = (
  ip: IpConfiguration | undefined,
  privateNetwork: string | undefined,
  version: string,
): sqladmin.IpConfiguration => ({
  ipv4Enabled: ip?.ipv4Enabled !== false,
  privateNetwork,
  allocatedIpRange: ip?.allocatedIpRange,
  sslMode: ip?.sslMode,
  requireSsl: ip?.sslMode !== undefined ? requireSslOf(ip.sslMode, version) : undefined,
});

const dataApiAccessOf = (enabled: boolean | undefined) => {
  if (enabled === true) return "ALLOW_DATA_API";
  if (enabled === false) return "DISALLOW_DATA_API";
  return undefined;
};

const insertBody = (
  news: InstanceProps,
  privateNetwork: string | undefined,
  instanceName: string,
  region: string,
  version: string,
  desiredLabels: Record<string, string>,
): sqladmin.DatabaseInstance => {
  const backupEnabled = news.backup?.enabled === true;
  return {
    name: instanceName,
    region,
    databaseVersion: version,
    rootPassword: news.rootPassword,
    settings: {
      tier: normalizeTier(news.tier),
      edition: normalizeEdition(news.edition),
      activationPolicy: normalizeActivation(news.activationPolicy),
      availabilityType: normalizeAvailability(news.availabilityType),
      dataDiskSizeGb: int64Input(String(news.dataDiskSizeGb ?? DEFAULT_DISK_SIZE_GB)),
      dataDiskType: normalizeDiskType(news.dataDiskType),
      deletionProtectionEnabled: news.deletionProtectionEnabled === true,
      connectorEnforcement: news.connectorEnforcement,
      userLabels: desiredLabels,
      storageAutoResize: news.storageAutoResize === true,
      ipConfiguration: ipConfigurationOf(news.ipConfiguration, privateNetwork, version),
      backupConfiguration: backupConfiguration(backupEnabled, version, news.backup),
      insightsConfig: news.insightsConfig,
      maintenanceWindow: news.maintenanceWindow,
      passwordValidationPolicy: news.passwordValidationPolicy,
      retainBackupsOnDelete: news.retainBackupsOnDelete,
      finalBackupConfig: news.finalBackupConfig,
      locationPreference: news.zone ? { zone: news.zone } : undefined,
      databaseFlags: news.databaseFlags,
      dataApiAccess: dataApiAccessOf(news.dataApiAccess),
    },
  };
};

const applyPatch = (project: string, instanceName: string, body: sqladmin.DatabaseInstance) =>
  sqladmin.patchInstances({ ...body, project, instance: instanceName }).pipe(
    Effect.retry({
      while: (error) => error._tag === "Conflict",
      times: 8,
      schedule: Schedule.spaced("5 seconds"),
    }),
  );

export const InstanceProvider = () =>
  Provider.succeed(Instance, {
    stables: [
      "instanceName",
      "project",
      "region",
      "databaseVersion",
      "connectionName",
      "selfLink",
      "createTime",
    ],

    diff: Effect.fn(function* ({ news, olds, output }) {
      if (!isResolved(news)) return undefined;
      const env = yield* GcpEnvironment.current;

      const previousName = olds?.instanceName ?? output?.instanceName;
      const nextName = news.instanceName ?? previousName;
      const previousRegion = normalizeRegion(olds?.region ?? output?.region, env.region);
      const nextRegion = normalizeRegion(news.region ?? output?.region, env.region);
      const previousVersion = normalizeVersion(olds?.databaseVersion ?? output?.databaseVersion);
      const nextVersion = normalizeVersion(news.databaseVersion ?? output?.databaseVersion);

      const nameChanged =
        previousName !== undefined && nextName !== undefined && previousName !== nextName;
      const regionChanged = previousRegion !== nextRegion;
      const versionChanged = previousVersion !== nextVersion;

      if (!nameChanged && !regionChanged && !versionChanged) {
        return undefined;
      }
      if (!nameChanged && !regionChanged && engineOf(previousVersion) === engineOf(nextVersion)) {
        // Same-engine major version upgrades run in place via instances.patch.
        return {
          action: "update" as const,
          stables: [
            "instanceName",
            "project",
            "region",
            "connectionName",
            "selfLink",
            "createTime",
          ],
        };
      }
      return {
        action: "replace" as const,
        deleteFirst: !nameChanged,
      };
    }),

    lookup: Effect.fn(function* ({ instanceName }) {
      const env = yield* GcpEnvironment.current;
      const existing = yield* getByName(env.project, instanceName);
      if (existing === undefined) return undefined;
      return toAttrs(existing, env.project, env.region);
    }, inLookupProject),

    read: Effect.fn(function* ({ id, olds, output }) {
      const env = yield* GcpEnvironment.current;
      const instanceName = yield* toName(id, olds?.instanceName, output?.instanceName);
      const existing = yield* getByName(env.project, instanceName);
      if (existing === undefined) return undefined;
      const attrs = toAttrs(existing, env.project, env.region);
      return (yield* hasAlchemyLabels(id, tagRecord(existing.settings?.userLabels)))
        ? attrs
        : Unowned(attrs);
    }),

    list: () =>
      Effect.gen(function* () {
        const env = yield* GcpEnvironment.current;
        return yield* sqladmin.listInstances
          .items({
            project: env.project,
            maxResults: 1000,
          })
          .pipe(
            Stream.filter((instance) =>
              Object.keys(instance.settings?.userLabels ?? {}).some((key) =>
                key.startsWith("alchemy-"),
              ),
            ),
            Stream.map((instance) => toAttrs(instance, env.project, env.region)),
            Stream.runCollect,
            Effect.map((chunk) => Array.from(chunk)),
            Effect.catchTag("NotFound", () => Effect.succeed([])),
          );
      }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const env = yield* GcpEnvironment.current;
      const instanceName = yield* toName(id, news.instanceName, output?.instanceName);
      const region = normalizeRegion(news.region ?? output?.region, env.region);
      const version = normalizeVersion(news.databaseVersion ?? output?.databaseVersion);
      const desiredLabels = {
        ...toLabels(news.labels),
        ...(yield* createInternalLabels(id)),
      };

      const desiredPrivateNetwork = yield* resolveNetworkPath(
        news.ipConfiguration?.privateNetwork,
        env.project,
      );

      let current = yield* getByName(env.project, output?.instanceName ?? instanceName);

      if (current === undefined) {
        const created = yield* sqladmin
          .insertInstances({
            ...insertBody(
              news,
              desiredPrivateNetwork,
              instanceName,
              region,
              version,
              desiredLabels,
            ),
            project: env.project,
          })
          .pipe(Effect.catchTag("Conflict", () => Effect.undefined));
        if (created !== undefined) {
          yield* waitForOperation(env.project, created);
        }
        current = yield* waitUntilExists(env.project, instanceName);
      }

      if (current === undefined) {
        return yield* new InstanceNotResolved({
          instanceName,
          project: env.project,
        });
      }

      const state = current.state ?? "";
      if (state !== "RUNNABLE" && state !== "SUSPENDED") {
        current = yield* waitUntilRunnable(env.project, instanceName);
      }

      if (normalizeVersion(current.databaseVersion) !== version) {
        const upgraded = yield* applyPatch(env.project, instanceName, {
          databaseVersion: version,
        });
        // A major version upgrade outlasts the default budget even on
        // db-f1-micro (33–54 minutes observed for POSTGRES_16 → POSTGRES_17).
        yield* waitForSqlOperation(env.project, upgraded, { budget: "2 hours" });
        current = yield* waitUntilRunnable(env.project, instanceName);
      }

      const settings = current.settings;
      const observedLabels = tagRecord(settings?.userLabels);
      const { upsert, removed } = diffLabels(observedLabels, desiredLabels);
      const labelsChanged = upsert.length > 0 || removed.length > 0;

      const desiredTier = normalizeTier(news.tier ?? settings?.tier);
      const tierChanged =
        news.tier !== undefined && (settings?.tier ?? DEFAULT_TIER) !== desiredTier;

      const desiredEdition = normalizeEdition(news.edition ?? settings?.edition);
      const editionChanged =
        news.edition !== undefined &&
        (settings?.edition ?? DEFAULT_EDITION).toUpperCase() !== desiredEdition;

      const desiredActivation = normalizeActivation(
        news.activationPolicy ?? settings?.activationPolicy,
      );
      const activationChanged =
        news.activationPolicy !== undefined &&
        (settings?.activationPolicy ?? DEFAULT_ACTIVATION).toUpperCase() !== desiredActivation;

      const desiredAvailability = normalizeAvailability(
        news.availabilityType ?? settings?.availabilityType,
      );
      const availabilityChanged =
        news.availabilityType !== undefined &&
        (settings?.availabilityType ?? DEFAULT_AVAILABILITY).toUpperCase() !== desiredAvailability;

      const desiredProtection = news.deletionProtectionEnabled === true;
      const protectionChanged =
        (settings?.deletionProtectionEnabled === true) !== desiredProtection;

      const desiredConnector = news.connectorEnforcement?.toUpperCase();
      const connectorChanged =
        desiredConnector !== undefined &&
        (settings?.connectorEnforcement ?? "NOT_REQUIRED") !== desiredConnector;

      const ip = news.ipConfiguration;
      const observedIp = settings?.ipConfiguration;
      const desiredSslMode = ip?.sslMode?.toUpperCase();
      const ipConfiguration: sqladmin.IpConfiguration = {
        ipv4Enabled:
          ip?.ipv4Enabled !== undefined && (observedIp?.ipv4Enabled !== false) !== ip.ipv4Enabled
            ? ip.ipv4Enabled
            : undefined,
        privateNetwork:
          desiredPrivateNetwork !== undefined &&
          /projects\/[^/]+\/global\/networks\/[^/]+/.exec(observedIp?.privateNetwork ?? "")?.[0] !==
            desiredPrivateNetwork
            ? desiredPrivateNetwork
            : undefined,
        allocatedIpRange:
          ip?.allocatedIpRange !== undefined && observedIp?.allocatedIpRange !== ip.allocatedIpRange
            ? ip.allocatedIpRange
            : undefined,
        ...(desiredSslMode !== undefined && observedIp?.sslMode !== desiredSslMode
          ? { sslMode: desiredSslMode, requireSsl: requireSslOf(desiredSslMode, version) }
          : {}),
      };
      const ipChanged = Object.values(ipConfiguration).some((value) => value !== undefined);

      const backup = news.backup;
      const observedBackup = settings?.backupConfiguration;
      const desiredBackup = backup?.enabled ?? observedBackup?.enabled === true;
      const backupChanged =
        (backup?.enabled !== undefined && (observedBackup?.enabled === true) !== desiredBackup) ||
        (backup?.retainedBackups !== undefined &&
          observedBackup?.backupRetentionSettings?.retainedBackups !== backup.retainedBackups) ||
        (backup?.transactionLogRetentionDays !== undefined &&
          observedBackup?.transactionLogRetentionDays !== backup.transactionLogRetentionDays) ||
        (backup?.startTime !== undefined && observedBackup?.startTime !== backup.startTime) ||
        (backup?.location !== undefined && (observedBackup?.location ?? "") !== backup.location);

      const queryInsightsChanged = insightsChanged(news.insightsConfig, settings?.insightsConfig);
      const maintenanceChanged = maintenanceWindowChanged(
        news.maintenanceWindow,
        settings?.maintenanceWindow,
      );
      const passwordChanged = passwordPolicyChanged(
        news.passwordValidationPolicy,
        settings?.passwordValidationPolicy,
      );
      const retainBackupsChanged =
        news.retainBackupsOnDelete !== undefined &&
        (settings?.retainBackupsOnDelete === true) !== news.retainBackupsOnDelete;
      const finalBackupConfigChanged = finalBackupChanged(
        news.finalBackupConfig,
        settings?.finalBackupConfig,
      );

      const autoResizeChanged =
        news.storageAutoResize !== undefined &&
        (settings?.storageAutoResize === true) !== news.storageAutoResize;

      const desiredDisk = news.dataDiskSizeGb;
      const currentDisk = diskSizeOf(int64Strings(settings?.dataDiskSizeGb));
      const diskChanged =
        desiredDisk !== undefined && currentDisk !== undefined && desiredDisk > currentDisk;

      const desiredZone = news.zone;
      const zoneChanged =
        desiredZone !== undefined &&
        (current.gceZone ?? settings?.locationPreference?.zone) !== desiredZone;

      const flagsChanged =
        news.databaseFlags !== undefined &&
        flagsKey(settings?.databaseFlags) !== flagsKey(news.databaseFlags);

      const desiredDataApi = dataApiAccessOf(news.dataApiAccess);
      const dataApiChanged =
        desiredDataApi !== undefined &&
        (settings?.dataApiAccess ?? "DISALLOW_DATA_API") !== desiredDataApi;

      if (
        labelsChanged ||
        tierChanged ||
        editionChanged ||
        activationChanged ||
        availabilityChanged ||
        protectionChanged ||
        connectorChanged ||
        ipChanged ||
        backupChanged ||
        queryInsightsChanged ||
        maintenanceChanged ||
        passwordChanged ||
        retainBackupsChanged ||
        finalBackupConfigChanged ||
        autoResizeChanged ||
        diskChanged ||
        zoneChanged ||
        flagsChanged ||
        dataApiChanged
      ) {
        const nextLabels: Record<string, string | null> = {
          ...desiredLabels,
        };
        for (const key of removed) {
          nextLabels[key] = null;
        }
        const patched = yield* applyPatch(env.project, instanceName, {
          settings: {
            settingsVersion: settings?.settingsVersion,
            userLabels: nextLabels as unknown as Record<string, string>,
            tier: desiredTier,
            edition: news.edition !== undefined ? desiredEdition : undefined,
            activationPolicy: news.activationPolicy !== undefined ? desiredActivation : undefined,
            availabilityType: news.availabilityType !== undefined ? desiredAvailability : undefined,
            deletionProtectionEnabled: desiredProtection,
            connectorEnforcement: connectorChanged ? desiredConnector : undefined,
            dataDiskSizeGb: int64Input(diskChanged ? int64Input(String(desiredDisk)) : undefined),
            ipConfiguration: ipChanged ? ipConfiguration : undefined,
            backupConfiguration: backupChanged
              ? backupConfiguration(desiredBackup, version, backup)
              : undefined,
            insightsConfig: queryInsightsChanged ? news.insightsConfig : undefined,
            maintenanceWindow: maintenanceChanged ? news.maintenanceWindow : undefined,
            passwordValidationPolicy: passwordChanged ? news.passwordValidationPolicy : undefined,
            retainBackupsOnDelete: retainBackupsChanged ? news.retainBackupsOnDelete : undefined,
            finalBackupConfig: finalBackupConfigChanged ? news.finalBackupConfig : undefined,
            storageAutoResize: autoResizeChanged ? news.storageAutoResize : undefined,
            locationPreference: zoneChanged ? { zone: desiredZone } : undefined,
            databaseFlags: news.databaseFlags !== undefined ? news.databaseFlags : undefined,
            dataApiAccess: desiredDataApi,
          },
        });
        yield* waitForOperation(env.project, patched);
        current = yield* waitUntilRunnable(env.project, instanceName);
      }

      return toAttrs(current, env.project, env.region);
    }),

    delete: Effect.fn(function* ({ output, force }) {
      const env = yield* GcpEnvironment.current;
      const instanceName = output.instanceName;
      const existing = yield* getByName(env.project, instanceName);
      if (existing === undefined) return;

      if (existing.settings?.deletionProtectionEnabled === true) {
        if (force !== true) {
          return yield* new InstanceDeletionProtected({ instanceName });
        }
        const patched = yield* applyPatch(env.project, instanceName, {
          settings: {
            settingsVersion: existing.settings.settingsVersion,
            deletionProtectionEnabled: false,
          },
        }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));
        if (patched !== undefined) {
          yield* waitForOperation(env.project, patched);
        }
      }

      const operation = yield* sqladmin
        .deleteInstances({
          project: env.project,
          instance: instanceName,
        })
        .pipe(
          Effect.catchTag("NotFound", () => Effect.undefined),
          Effect.retry({
            while: (error) => error._tag === "Conflict",
            times: 8,
            schedule: Schedule.spaced("5 seconds"),
          }),
        );
      if (operation !== undefined) {
        yield* waitForOperation(env.project, operation);
      }
      yield* waitUntilGone(env.project, instanceName);
    }),
  });
