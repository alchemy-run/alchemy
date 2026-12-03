import * as external from "@distilled.cloud/aws/backup-external";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";
import {
  findResourceProviderByName,
  getLiveResourceProvider,
  readExternalTags,
  sameWire,
  syncExternalTags,
  toWire,
  waitUntilGone,
} from "./internal.ts";

/** A source reached at a network endpoint: a hostname or IP, optionally with a port. */
export interface EndpointConfiguration {
  /**
   * Hostname or IP address of the source, 1 to 253 characters.
   */
  endpoint: string;
}

export interface NasShareConfiguration {
  /**
   * Path of the share, e.g. `10.0.0.1:/nfs_share` or `//10.0.0.1/smb_share`.
   */
  sharePath: string;
  /**
   * The network protocol used to reach the share.
   */
  protocol: external.NasProtocol;
}

export interface OracledbClusterConfiguration {
  /**
   * SCAN endpoint used to connect to the cluster.
   */
  endpoint: string;
  /**
   * Endpoint used when the SCAN endpoint is not directly reachable.
   */
  alternativeEndpoint?: string;
}

export interface VmwareEsxiConfiguration {
  /**
   * Hostname or IP address of the ESXi host.
   */
  endpoint: string;
  /**
   * Maximum number of concurrent backup streams per datastore.
   */
  maxConcurrentStreamsPerDatastore?: number;
  /**
   * Minimum percentage of free datastore space a backup needs to proceed.
   * Set this or `minFreeDatastoreSpaceForBackupGB`, not both.
   */
  minFreeDatastoreSpaceForBackupPercentage?: number;
  /**
   * Minimum free datastore space, in GB, a backup needs to proceed. Set this
   * or `minFreeDatastoreSpaceForBackupPercentage`, not both.
   */
  minFreeDatastoreSpaceForBackupGB?: number;
}

export interface VmwareVcenterConfiguration extends VmwareEsxiConfiguration {
  /**
   * Maximum number of virtual machines backed up concurrently from the
   * vCenter Server.
   */
  maxConcurrentVmBackups?: number;
}

/**
 * What a resource provider connects to. Exactly one member is set, and it
 * decides the provider's type.
 */
export type ResourceProviderSource =
  | {
      /** A Microsoft SQL Server. */
      mssqlServer: EndpointConfiguration;
    }
  | {
      /** A network-attached storage (NAS) share. */
      nasShare: NasShareConfiguration;
    }
  | {
      /** An Oracle database server. */
      oracledbServer: EndpointConfiguration;
    }
  | {
      /** An Oracle database cluster. */
      oracledbCluster: OracledbClusterConfiguration;
    }
  | {
      /** A server host, for filesystem backups. */
      serverHost: EndpointConfiguration;
    }
  | {
      /** A VMware ESXi host. */
      vmwareEsxi: VmwareEsxiConfiguration;
    }
  | {
      /** A VMware vCenter Server. */
      vmwareVcenter: VmwareVcenterConfiguration;
    };

export interface MssqlDatabaseTargetConfiguration {
  /**
   * A backup job takes a full backup when the target's most recent full
   * backup is older than this many days (1 to 31), and an incremental backup
   * otherwise.
   */
  fullBackupAfterDays: number;
  /**
   * A cron expression, e.g. `cron(0 3 ? * SUN *)`: a backup job takes a full
   * backup when none has been taken since the expression last matched. It is
   * not a backup schedule and starts no jobs.
   */
  fullBackupAfterScheduleExpression?: string;
  /**
   * Number of parallel streams to use for the backup, 1 to 8.
   */
  backupStreamCount?: number;
  /**
   * Take copy-only backups, which do not reset the differential base or
   * truncate the transaction log. Used while migrating from another backup
   * solution.
   */
  isCopyOnlyFull: boolean;
  /**
   * How often to back up the transaction log, in minutes (15 to 1440).
   */
  logBackupFrequencyInMinutes?: number;
}

export interface NasFilesystemTargetConfiguration {
  /**
   * Whether data may be transferred from the share unencrypted.
   */
  allowUnencryptedDataTransfer: boolean;
}

export interface OracledbDatabaseTargetConfiguration {
  /**
   * A backup job takes a full backup when the target's most recent full
   * backup is older than this many days (1 to 31), and an incremental backup
   * otherwise.
   */
  fullBackupAfterDays: number;
  /**
   * A cron expression, e.g. `cron(0 3 ? * SUN *)`: a backup job takes a full
   * backup when none has been taken since the expression last matched. It is
   * not a backup schedule and starts no jobs.
   */
  fullBackupAfterScheduleExpression?: string;
  /**
   * Number of backup channels to use, 1 to 255.
   */
  backupChannelCount?: number;
  /**
   * Hostname of the node to use as the backup leader.
   */
  backupNodeHostName?: string;
  /**
   * How often to back up the archive log, in minutes (15 to 1440).
   */
  logBackupFrequencyInMinutes?: number;
  /**
   * How long logs are kept on the host, in hours.
   */
  logRetentionOnHostInHours?: number;
}

export interface ServerFilesystemBackupScript {
  /**
   * Path of the script on the server.
   */
  scriptPath: string | Redacted.Redacted<string>;
  /**
   * Parameters passed to the script, up to 256 characters.
   */
  scriptParams?: string;
  /**
   * How long the script may run, in minutes.
   */
  timeoutInMinutes?: number;
}

export interface ServerFilesystemTargetConfiguration {
  /**
   * How consistent the backup must be. The `CRASH_CONSISTENT` values apply
   * only to Windows servers.
   */
  backupConsistency?: external.ServerFilesystemBackupConsistency;
  /**
   * A script to run on the server before a backup.
   */
  preBackupScript?: ServerFilesystemBackupScript & {
    /**
     * Whether the backup continues when the script fails.
     */
    continueBackupOnScriptFailure: boolean;
  };
  /**
   * A script to run on the server after a backup.
   */
  postBackupScript?: ServerFilesystemBackupScript;
}

export interface VmwareVmTargetConfiguration {
  /**
   * Whether to take an application-consistent or a crash-consistent
   * snapshot, and whether to fall back from the first to the second.
   */
  backupConsistency?: external.VmwareVmBackupConsistency;
}

/**
 * The default backup configuration a resource provider gives the resource
 * targets it discovers, by target type.
 */
export interface ResourceTargetDefaults {
  /** Defaults for Microsoft SQL Server databases. */
  mssqlDatabase?: MssqlDatabaseTargetConfiguration;
  /** Defaults for network-attached storage (NAS) filesystems. */
  nasFilesystem?: NasFilesystemTargetConfiguration;
  /** Defaults for Oracle databases. */
  oracledbDatabase?: OracledbDatabaseTargetConfiguration;
  /** Defaults for server filesystems. */
  serverFilesystem?: ServerFilesystemTargetConfiguration;
  /** Defaults for VMware virtual machines. */
  vmwareVm?: VmwareVmTargetConfiguration;
}

export interface ResourceProviderProps {
  /**
   * ARN of the appliance that backs up this source. Changing it migrates the
   * resource provider, and its resource targets, to the other appliance.
   */
  applianceArn: string;
  /**
   * Name of the resource provider, up to 64 characters. If omitted, a unique
   * name is generated from the app, stage, and logical ID.
   */
  name?: string;
  /**
   * What the resource provider connects to. The member that is set decides
   * the provider's type, and changing to a different member replaces the
   * resource provider.
   */
  source: ResourceProviderSource;
  /**
   * ARN of the AWS Secrets Manager secret holding the credentials the
   * appliance uses to reach the source.
   */
  secretConfigurationArn?: string;
  /**
   * The default backup configuration for the resource targets this provider
   * discovers, by target type.
   */
  targetDefaults: ResourceTargetDefaults;
  /**
   * Tags applied to each resource target when it is discovered (up to 10).
   */
  targetTagsOnCreate?: Record<string, string>;
  /**
   * Tag keys whose values are copied from the source's own resources to
   * their resource targets (up to 10).
   */
  targetTagKeysToSync?: string[];
  /**
   * Days after which a resource target the source no longer reports
   * (`NOT_FOUND`) is deleted automatically. Omit to keep such targets.
   */
  autoDeleteNotFoundTargetsAfterDays?: number;
  /**
   * Tags to apply to the resource provider. Merged with internal Alchemy tags.
   */
  tags?: Record<string, string>;
}

export interface ResourceProvider extends Resource<
  "AWS.BackupExternal.ResourceProvider",
  ResourceProviderProps,
  {
    /**
     * ARN of the resource provider.
     */
    resourceProviderArn: string;
    /**
     * Name of the resource provider.
     */
    name: string;
    /**
     * ARN of the appliance the resource provider belongs to.
     */
    applianceArn: string;
    /**
     * The type of source the resource provider connects to.
     */
    providerType: external.ResourceProviderType;
    /**
     * The status of the resource provider's last sync, migration or deletion.
     */
    status: external.ResourceProviderStatus;
  },
  never,
  Providers,
  ResourceProviderLookup
> {}

/**
 * Props for {@link ResourceProvider.lookup}: find a resource provider this
 * stack doesn't manage, in the ambient account and region.
 */
export interface ResourceProviderLookup {
  /** The ARN of the existing resource provider. */
  resourceProviderArn: string;
}

/**
 * An AWS Backup resource provider — one source a backup appliance protects: a
 * VMware vCenter Server or ESXi host, a SQL Server or Oracle database server,
 * a file server, or a NAS share.
 *
 * The appliance connects to the source and discovers what it holds (virtual
 * machines, databases, filesystems) as resource targets, each of which a
 * backup plan can then select. A resource provider needs an appliance that has
 * been activated.
 *
 * ### Registering a Source
 * **Example:** A VMware vCenter Server
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const vcenter = yield* AWS.BackupExternal.ResourceProvider("Vcenter", {
 *   applianceArn: appliance.applianceArn,
 *   source: { vmwareVcenter: { endpoint: "vcenter.corp.example.com" } },
 *   secretConfigurationArn: credentials.secretArn,
 *   targetDefaults: {
 *     vmwareVm: { backupConsistency: "APP_CONSISTENT_FALLBACK_TO_CRASH_CONSISTENT" },
 *   },
 * });
 * ```
 *
 * **Example:** A NAS share
 * ```typescript
 * const share = yield* AWS.BackupExternal.ResourceProvider("Share", {
 *   applianceArn: appliance.applianceArn,
 *   source: { nasShare: { sharePath: "10.0.0.5:/exports/home", protocol: "NFS_4_1" } },
 *   targetDefaults: { nasFilesystem: { allowUnencryptedDataTransfer: false } },
 * });
 * ```
 *
 * **Example:** A SQL Server with log backups
 * ```typescript
 * const sql = yield* AWS.BackupExternal.ResourceProvider("Sql", {
 *   applianceArn: appliance.applianceArn,
 *   source: { mssqlServer: { endpoint: "sql01.corp.example.com" } },
 *   secretConfigurationArn: credentials.secretArn,
 *   targetDefaults: {
 *     mssqlDatabase: {
 *       fullBackupAfterDays: 7,
 *       isCopyOnlyFull: false,
 *       logBackupFrequencyInMinutes: 15,
 *     },
 *   },
 * });
 * ```
 *
 * ### Discovered Targets
 * **Example:** Tag targets as they are discovered
 * ```typescript
 * const vcenter = yield* AWS.BackupExternal.ResourceProvider("Vcenter", {
 *   applianceArn: appliance.applianceArn,
 *   source: { vmwareVcenter: { endpoint: "vcenter.corp.example.com" } },
 *   targetDefaults: { vmwareVm: {} },
 *   targetTagsOnCreate: { backup: "daily" },
 *   targetTagKeysToSync: ["owner"],
 *   autoDeleteNotFoundTargetsAfterDays: 30,
 * });
 * ```
 *
 * ### Looking up an existing resource provider
 * `ResourceProvider.lookup` references a resource provider Alchemy doesn't
 * manage (created in the console or by another stack), found by
 * `resourceProviderArn`. It is read during plan/deploy and never created,
 * updated or deleted.
 *
 * **Example:** Reference an existing resource provider
 * ```typescript
 * const vcenter = AWS.BackupExternal.ResourceProvider.lookup({ resourceProviderArn });
 * ```
 *
 * @resource
 */
export const ResourceProvider = Resource<ResourceProvider>("AWS.BackupExternal.ResourceProvider");

const providerTypes = {
  mssqlServer: "MSSQL_SERVER",
  nasShare: "NAS_SHARE",
  oracledbServer: "ORACLEDB_SERVER",
  oracledbCluster: "ORACLEDB_CLUSTER",
  serverHost: "SERVER_HOST",
  vmwareEsxi: "VMWARE_ESXI",
  vmwareVcenter: "VMWARE_VCENTER",
} as const satisfies Record<string, external.ResourceProviderType>;

/** The provider type the set member of a `source` selects. */
const providerTypeOf = (source: ResourceProviderSource): external.ResourceProviderType =>
  providerTypes[Object.keys(source)[0] as keyof typeof providerTypes];

class ResourceProviderMigrationFailed extends Data.TaggedError("ResourceProviderMigrationFailed")<{
  readonly message: string;
}> {}

class ResourceProviderMigrating extends Data.TaggedError("ResourceProviderMigrating")<{
  readonly arn: string;
}> {}

export const ResourceProviderProvider = () =>
  Provider.effect(
    ResourceProvider,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (id: string, props: { name?: string | undefined }) {
        return props.name ?? (yield* createPhysicalName({ id, maxLength: 64 }));
      });

      const toAttributes = (live: {
        Arn: string;
        Name?: string | undefined;
        ApplianceArn: string;
        ProviderType: external.ResourceProviderType;
        Status: external.ResourceProviderStatus;
      }) => ({
        resourceProviderArn: live.Arn,
        name: live.Name ?? "",
        applianceArn: live.ApplianceArn,
        providerType: live.ProviderType,
        status: live.Status,
      });

      return ResourceProvider.Provider.of({
        stables: ["resourceProviderArn", "providerType"],
        list: () =>
          external.listResourceProviders.items({}).pipe(
            Stream.filter((item) => item.Status !== "DELETING"),
            Stream.runCollect,
            Effect.map((items) => Array.from(items).map(toAttributes)),
          ),
        lookup: Effect.fn(function* ({ resourceProviderArn }) {
          const found = yield* getLiveResourceProvider(resourceProviderArn);
          return found ? toAttributes(found) : undefined;
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const found = output?.resourceProviderArn
            ? yield* getLiveResourceProvider(output.resourceProviderArn)
            : olds?.applianceArn
              ? yield* findResourceProviderByName(olds.applianceArn, yield* createName(id, olds))
              : undefined;
          if (!found) return undefined;
          const tags = yield* readExternalTags(found.Arn);
          return (yield* hasAlchemyTags(id, tags))
            ? toAttributes(found)
            : Unowned(toAttributes(found));
        }),
        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return undefined;
          if (providerTypeOf(olds.source) !== providerTypeOf(news.source)) {
            return { action: "replace" } as const;
          }
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          // A generated name is kept once assigned, so a change to the
          // generator never renames the resource provider.
          const desiredName = news.name ?? output?.name ?? (yield* createName(id, news));
          const desired = {
            Name: desiredName,
            ProviderConfiguration: toWire<external.ResourceProviderConfiguration>(news.source),
            SecretConfigurationArn: news.secretConfigurationArn,
            TargetConfiguration: toWire<external.ResourceTargetConfigurations>(news.targetDefaults),
            TargetTagsOnCreate: news.targetTagsOnCreate,
            TargetTagKeysToSync: news.targetTagKeysToSync,
            AutoDeleteNotFoundTargetsAfterDays: news.autoDeleteNotFoundTargetsAfterDays,
          };

          // OBSERVE — cloud state is authoritative; `output` only caches the
          // ARN. A cached ARN that no longer resolves falls through to a
          // search by name, then to "missing".
          let arn = (
            (output?.resourceProviderArn
              ? yield* getLiveResourceProvider(output.resourceProviderArn)
              : undefined) ??
            (yield* findResourceProviderByName(news.applianceArn, output?.name ?? desiredName))
          )?.Arn;

          // ENSURE — register the source when it is missing. A
          // ConflictException means a peer registered the same name first.
          if (arn === undefined) {
            arn = yield* external
              .createResourceProvider({
                ApplianceArn: news.applianceArn,
                ProviderType: providerTypeOf(news.source),
                ...desired,
                Tags: { ...news.tags, ...(yield* createInternalTags(id)) },
              })
              .pipe(
                Effect.map((created) => created.Arn),
                Effect.catchTag("ConflictException", (error) =>
                  findResourceProviderByName(news.applianceArn, desiredName).pipe(
                    Effect.flatMap((found) =>
                      found ? Effect.succeed(found.Arn) : Effect.fail(error),
                    ),
                  ),
                ),
              );
          }
          const resourceProviderArn = arn;
          const observe = external.getResourceProvider({ Arn: resourceProviderArn });

          // SYNC appliance — a provider on another appliance migrates there,
          // taking its resource targets with it. Migration is asynchronous.
          let observed = yield* observe;
          if (observed.ApplianceArn !== news.applianceArn && observed.Status !== "MIGRATING") {
            yield* external.startResourceProviderMigration({
              Arn: resourceProviderArn,
              DestinationApplianceArn: news.applianceArn,
            });
            observed = yield* observe;
          }
          if (observed.Status === "MIGRATING") {
            observed = yield* observe.pipe(
              Effect.flatMap((current) =>
                current.Status === "MIGRATING"
                  ? Effect.fail(new ResourceProviderMigrating({ arn: resourceProviderArn }))
                  : Effect.succeed(current),
              ),
              Effect.retry({
                while: (error) => error._tag === "ResourceProviderMigrating",
                schedule: Schedule.max([Schedule.spaced("5 seconds"), Schedule.recurs(10)]),
              }),
            );
          }
          if (
            observed.Status === "MIGRATION_FAILED" &&
            observed.ApplianceArn !== news.applianceArn
          ) {
            return yield* new ResourceProviderMigrationFailed({
              message: `Resource provider ${resourceProviderArn} did not migrate to ${news.applianceArn}: ${observed.StatusMessage ?? "no reason given"}`,
            });
          }

          // SYNC settings — diff the observed provider against the desired
          // props and send only the members that differ. Removing the
          // automatic-deletion window turns it off (`-1`).
          const delta: Omit<external.UpdateResourceProviderInput, "Arn"> = {
            ...(observed.Name === desired.Name ? {} : { Name: desired.Name }),
            ...(sameWire(observed.ProviderConfiguration, desired.ProviderConfiguration)
              ? {}
              : { ProviderConfiguration: desired.ProviderConfiguration }),
            ...(desired.SecretConfigurationArn === undefined ||
            observed.SecretConfigurationArn === desired.SecretConfigurationArn
              ? {}
              : { SecretConfigurationArn: desired.SecretConfigurationArn }),
            ...(sameWire(observed.TargetConfiguration, desired.TargetConfiguration)
              ? {}
              : { TargetConfiguration: desired.TargetConfiguration }),
            ...(sameWire(observed.TargetTagsOnCreate ?? {}, desired.TargetTagsOnCreate ?? {})
              ? {}
              : { TargetTagsOnCreate: desired.TargetTagsOnCreate ?? {} }),
            ...(sameWire(observed.TargetTagKeysToSync ?? [], desired.TargetTagKeysToSync ?? [])
              ? {}
              : { TargetTagKeysToSync: desired.TargetTagKeysToSync ?? [] }),
            ...(observed.AutoDeleteNotFoundTargetsAfterDays ===
            desired.AutoDeleteNotFoundTargetsAfterDays
              ? {}
              : {
                  AutoDeleteNotFoundTargetsAfterDays:
                    desired.AutoDeleteNotFoundTargetsAfterDays ?? -1,
                }),
          };
          if (Object.keys(delta).length > 0) {
            yield* external.updateResourceProvider({ Arn: resourceProviderArn, ...delta });
          }

          // SYNC tags — against observed cloud tags (adoption-safe).
          yield* syncExternalTags(resourceProviderArn, id, news.tags);

          yield* session.note(resourceProviderArn);
          return toAttributes(yield* observe);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* external
            .deleteResourceProvider({ Arn: output.resourceProviderArn })
            .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.void));
          yield* waitUntilGone(
            output.resourceProviderArn,
            external
              .getResourceProvider({ Arn: output.resourceProviderArn })
              .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined)),
          );
        }),
      });
    }),
  );
