import * as external from "@distilled.cloud/aws/backup-external";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { toRedactedString } from "../IAM/common.ts";
import type { Providers } from "../Providers.ts";
import {
  findApplianceByName,
  getLiveAppliance,
  isApplianceGone,
  readExternalTags,
  sameWire,
  syncExternalTags,
  waitUntilGone,
} from "./internal.ts";

export interface ApplianceNetworkConfiguration {
  /**
   * The subnet gateway for the appliance, e.g. `10.0.0.1`.
   *
   * Fixed at creation — changing it replaces the appliance.
   */
  subnetGateway: string;
  /**
   * The subnet mask for the appliance, e.g. `255.255.255.0`.
   *
   * Fixed at creation — changing it replaces the appliance.
   */
  subnetMask: string;
  /**
   * The Domain Name System (DNS) servers for the appliance.
   */
  dnsServers: string[];
  /**
   * The Network Time Protocol (NTP) servers for the appliance.
   */
  ntpServers: string[];
  /**
   * The domain name for the appliance.
   */
  domainName?: string;
  /**
   * The domain search list for the appliance.
   */
  searchDomains?: string[];
}

export interface AgentAutoUpgrade {
  /**
   * First hour (0–23, UTC) of the daily window in which the appliance may
   * upgrade its agents. The upgrade fires once a day at a random time inside
   * the window.
   */
  startHourUtc: number;
  /**
   * Last hour (0–23, UTC) of the daily window. A window may wrap midnight
   * (`startHourUtc: 22`, `endHourUtc: 4`), and must be at least one hour long.
   */
  endHourUtc: number;
}

export interface ApplianceProps {
  /**
   * Name of the appliance: 2 to 50 letters, numbers, hyphens, and
   * underscores. If omitted, a unique name is generated from the app, stage,
   * and logical ID. The name can be changed in place.
   */
  applianceName?: string;
  /**
   * The environment the appliance runs in: `EC2` for an appliance deployed
   * from an Amazon Machine Image, `VMWARE` for one deployed from an Open
   * Virtual Appliance (OVA) image.
   *
   * Fixed at creation — changing it replaces the appliance.
   */
  environmentType: external.ApplianceEnvironmentType;
  /**
   * ARN of the IAM role the appliance uses to reach AWS Backup. The role's
   * trust policy must let `backup-external.amazonaws.com` call both
   * `sts:AssumeRole` and `sts:TagSession`, and the role needs the
   * `AWSBackupServiceRolePolicyForBackupAppliance` managed policy.
   */
  applianceIamRoleArn: string;
  /**
   * The number of node failures the appliance can tolerate.
   */
  nodeFaultTolerance: number;
  /**
   * The network configuration of the appliance.
   */
  networkConfiguration: ApplianceNetworkConfiguration;
  /**
   * Whether the appliance runs backup and restore jobs (`RUNNING`) or holds
   * them (`PAUSED`). Omit to leave the mode as AWS reports it. An appliance
   * that has not been activated yet is `PENDING` and has no mode to change.
   */
  operationMode?: external.ApplianceOperationModeForUpdate;
  /**
   * The daily window in which the appliance may upgrade the agents of its
   * resource providers automatically. Omit to leave the appliance's upgrade
   * settings as they are; pass `false` to turn automatic upgrades off.
   */
  agentAutoUpgrade?: AgentAutoUpgrade | false;
  /**
   * Delete the appliance without waiting for it to confirm the deletion. AWS
   * accepts a forced delete only for an appliance that is `DISCONNECTED` or
   * whose deletion failed (`DELETE_FAILED`), so it is applied only then.
   *
   * @default false
   */
  forceDelete?: boolean;
  /**
   * Tags to apply to the appliance. Merged with internal Alchemy tags.
   */
  tags?: Record<string, string>;
}

export interface Appliance extends Resource<
  "AWS.BackupExternal.Appliance",
  ApplianceProps,
  {
    /**
     * ARN of the appliance.
     */
    applianceArn: string;
    /**
     * Name of the appliance.
     */
    applianceName: string;
    /**
     * The environment the appliance runs in.
     */
    environmentType: external.ApplianceEnvironmentType;
    /**
     * The management status of the appliance. `PENDING` until its first node
     * is activated.
     */
    managementStatus: external.ApplianceManagementStatus;
    /**
     * The token that activates the appliance, entered when the appliance
     * image first boots. Only present while the appliance is `PENDING`.
     */
    activationToken: Redacted.Redacted<string> | undefined;
    /**
     * When the activation token expires, as an ISO 8601 timestamp. A later
     * deploy issues a fresh token.
     */
    activationTokenExpiresAt: string | undefined;
    /**
     * The appliance image to deploy: the Amazon Machine Image (AMI) ID for an
     * `EC2` appliance, or the URL of the Open Virtual Appliance (OVA) image
     * for a `VMWARE` appliance. Only present while the appliance is `PENDING`.
     */
    image: Redacted.Redacted<string> | undefined;
    /**
     * The URL of the root certificate that signs the OVA image of a `VMWARE`
     * appliance.
     */
    imageRootCertificateUrl: Redacted.Redacted<string> | undefined;
  },
  never,
  Providers,
  ApplianceLookup
> {}

/**
 * Props for {@link Appliance.lookup}: find a backup appliance this stack
 * doesn't manage, in the ambient account and region.
 */
export type ApplianceLookup =
  | {
      /** The ARN of the existing appliance. */
      applianceArn: string;
    }
  | {
      /** The name of the existing appliance. */
      applianceName: string;
    };

/**
 * An AWS Backup appliance — backup software that runs on your own hardware,
 * or on EC2, and protects the workloads AWS Backup cannot reach directly:
 * VMware virtual machines, SQL Server and Oracle databases, file servers and
 * NAS shares.
 *
 * Declaring an appliance registers it with AWS Backup and returns what its
 * image needs to activate: `image` to deploy and `activationToken` to enter on
 * first boot. Until a node activates, the appliance is `PENDING`.
 *
 * ### Registering an Appliance
 * **Example:** A VMware appliance
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const role = yield* AWS.IAM.Role("ApplianceRole", {
 *   assumeRolePolicyDocument: {
 *     Version: "2012-10-17",
 *     Statement: [
 *       {
 *         Effect: "Allow",
 *         Principal: { Service: "backup-external.amazonaws.com" },
 *         Action: ["sts:AssumeRole", "sts:TagSession"],
 *       },
 *     ],
 *   },
 *   managedPolicyArns: [
 *     "arn:aws:iam::aws:policy/service-role/AWSBackupServiceRolePolicyForBackupAppliance",
 *   ],
 * });
 *
 * const appliance = yield* AWS.BackupExternal.Appliance("Datacenter", {
 *   environmentType: "VMWARE",
 *   applianceIamRoleArn: role.roleArn,
 *   nodeFaultTolerance: 1,
 *   networkConfiguration: {
 *     subnetGateway: "10.0.0.1",
 *     subnetMask: "255.255.255.0",
 *     dnsServers: ["10.0.0.2"],
 *     ntpServers: ["time.aws.com"],
 *   },
 * });
 * ```
 *
 * **Example:** Read what the appliance image needs to activate
 * ```typescript
 * return {
 *   image: appliance.image,
 *   activationToken: appliance.activationToken,
 *   expiresAt: appliance.activationTokenExpiresAt,
 * };
 * ```
 *
 * ### Agent Upgrades
 * **Example:** Upgrade agents overnight
 * ```typescript
 * const appliance = yield* AWS.BackupExternal.Appliance("Datacenter", {
 *   environmentType: "VMWARE",
 *   applianceIamRoleArn: role.roleArn,
 *   nodeFaultTolerance: 1,
 *   networkConfiguration,
 *   agentAutoUpgrade: { startHourUtc: 22, endHourUtc: 4 },
 * });
 * ```
 *
 * ### Pausing an Appliance
 * **Example:** Hold backup and restore jobs
 * ```typescript
 * const appliance = yield* AWS.BackupExternal.Appliance("Datacenter", {
 *   environmentType: "VMWARE",
 *   applianceIamRoleArn: role.roleArn,
 *   nodeFaultTolerance: 1,
 *   networkConfiguration,
 *   operationMode: "PAUSED",
 * });
 * ```
 *
 * ### Looking up an existing appliance
 * `Appliance.lookup` references an appliance Alchemy doesn't manage (created
 * in the console or by another stack), found by `applianceArn` or
 * `applianceName`. It is read during plan/deploy and never created, updated or
 * deleted.
 *
 * **Example:** Reference an existing appliance
 * ```typescript
 * const appliance = AWS.BackupExternal.Appliance.lookup({ applianceName: "datacenter" });
 * ```
 *
 * @resource
 */
export const Appliance = Resource<Appliance>("AWS.BackupExternal.Appliance");

/**
 * AWS Backup checks that it can assume the appliance's IAM role when the role
 * is passed. A role created in the same deploy takes a few seconds to
 * propagate, and until then the call fails with a ValidationException saying
 * the "Appliance IAM Role cannot be assumed by AWS Backup External" (then that
 * its trust policy "does not allow sts:TagSession", then that it "does not
 * have the backup-external:AppliancePlatform permission"). Retry, bounded,
 * through that window.
 */
const retryWhileRolePropagates = <A, E extends { _tag: string; message?: string }, R>(
  self: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.retry(self, {
    while: (e) =>
      e._tag === "ValidationException" && (e.message ?? "").includes("Appliance IAM Role"),
    schedule: Schedule.max([Schedule.spaced("4 seconds"), Schedule.recurs(10)]),
  });

export const ApplianceProvider = () =>
  Provider.effect(
    Appliance,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (
        id: string,
        props: { applianceName?: string | undefined },
      ) {
        return props.applianceName ?? (yield* createPhysicalName({ id, maxLength: 50 }));
      });

      // The activation token and image only exist until the appliance's first
      // node activates, so they are read only while it is PENDING.
      const readActivation = Effect.fn(function* (
        applianceArn: string,
        status: external.ApplianceManagementStatus,
      ) {
        const credentials =
          status === "PENDING"
            ? yield* external
                .getActivationCredentials({ ApplianceArn: applianceArn })
                .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined))
            : undefined;
        return {
          activationToken: toRedactedString(credentials?.ActivationToken),
          activationTokenExpiresAt: credentials?.ActivationTokenExpiresAt.toISOString(),
          image: toRedactedString(credentials?.Image),
          imageRootCertificateUrl: toRedactedString(
            credentials?.AwsOvaImageRootCertificateDownloadUrl,
          ),
        };
      });

      const toAttributes = Effect.fn(function* (live: {
        ApplianceArn: string;
        ApplianceName: string;
        EnvironmentType: external.ApplianceEnvironmentType;
        ApplianceManagementStatus: external.ApplianceManagementStatus;
      }) {
        return {
          applianceArn: live.ApplianceArn,
          applianceName: live.ApplianceName,
          environmentType: live.EnvironmentType,
          managementStatus: live.ApplianceManagementStatus,
          ...(yield* readActivation(live.ApplianceArn, live.ApplianceManagementStatus)),
        };
      });

      return Appliance.Provider.of({
        stables: ["applianceArn", "environmentType"],
        list: () =>
          external.listAppliances.items({}).pipe(
            Stream.filter((item) => !isApplianceGone(item.ApplianceManagementStatus)),
            Stream.runCollect,
            Effect.map((items) =>
              Array.from(items).map((item) => ({
                applianceArn: item.ApplianceArn,
                applianceName: item.ApplianceName,
                environmentType: item.EnvironmentType,
                managementStatus: item.ApplianceManagementStatus,
                activationToken: undefined,
                activationTokenExpiresAt: undefined,
                image: undefined,
                imageRootCertificateUrl: undefined,
              })),
            ),
          ),
        lookup: Effect.fn(function* (props) {
          const found =
            "applianceArn" in props
              ? yield* getLiveAppliance(props.applianceArn)
              : yield* findApplianceByName(props.applianceName);
          return found ? yield* toAttributes(found) : undefined;
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const found = output?.applianceArn
            ? yield* getLiveAppliance(output.applianceArn)
            : yield* findApplianceByName(yield* createName(id, olds ?? {}));
          if (!found) return undefined;
          const attrs = yield* toAttributes(found);
          const tags = yield* readExternalTags(found.ApplianceArn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }),
        diff: Effect.fn(function* ({ news, olds, output }) {
          if (!isResolved(news)) return undefined;
          const oldNetwork = olds.networkConfiguration;
          const newNetwork = news.networkConfiguration;
          if (
            olds.environmentType !== news.environmentType ||
            oldNetwork.subnetGateway !== newNetwork.subnetGateway ||
            oldNetwork.subnetMask !== newNetwork.subnetMask
          ) {
            return { action: "replace" } as const;
          }
          // An appliance that no node has activated rejects every settings
          // update with a ConflictException ("is in state PENDING"). It holds
          // no backups yet, so changing its settings registers a new one.
          const settingsChanged =
            olds.applianceName !== news.applianceName ||
            olds.applianceIamRoleArn !== news.applianceIamRoleArn ||
            olds.nodeFaultTolerance !== news.nodeFaultTolerance ||
            olds.operationMode !== news.operationMode ||
            !sameWire(
              { ...oldNetwork, subnetGateway: undefined, subnetMask: undefined },
              { ...newNetwork, subnetGateway: undefined, subnetMask: undefined },
            );
          if (settingsChanged && output?.applianceArn) {
            const live = yield* getLiveAppliance(output.applianceArn);
            if (live?.ApplianceManagementStatus === "PENDING") {
              return { action: "replace" } as const;
            }
          }
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          // The name the appliance should carry. A generated name is kept
          // once assigned, so a change to the generator never renames it.
          const desiredName =
            news.applianceName ?? output?.applianceName ?? (yield* createName(id, news));
          const applianceName = output?.applianceName ?? desiredName;
          const network = news.networkConfiguration;

          // OBSERVE — cloud state is authoritative; `output` only caches the
          // ARN. A cached ARN that no longer resolves falls through to a
          // search by name, then to "missing".
          let applianceArn = (
            (output?.applianceArn ? yield* getLiveAppliance(output.applianceArn) : undefined) ??
            (yield* findApplianceByName(applianceName))
          )?.ApplianceArn;

          // ENSURE — register the appliance when it is missing. A
          // ConflictException means a peer registered the same name first.
          if (applianceArn === undefined) {
            applianceArn = yield* external
              .createAppliance({
                ApplianceName: desiredName,
                EnvironmentType: news.environmentType,
                ApplianceIamRoleArn: news.applianceIamRoleArn,
                NodeFaultTolerance: news.nodeFaultTolerance,
                NetworkConfiguration: {
                  SubnetGateway: network.subnetGateway,
                  SubnetMask: network.subnetMask,
                  DnsServers: network.dnsServers,
                  NtpServers: network.ntpServers,
                  DomainName: network.domainName,
                  SearchDomains: network.searchDomains,
                },
                Tags: { ...news.tags, ...(yield* createInternalTags(id)) },
              })
              .pipe(
                retryWhileRolePropagates,
                Effect.map((created) => created.ApplianceArn),
                Effect.catchTag("ConflictException", (error) =>
                  findApplianceByName(desiredName).pipe(
                    Effect.flatMap((found) =>
                      found ? Effect.succeed(found.ApplianceArn) : Effect.fail(error),
                    ),
                  ),
                ),
              );
          }

          // SYNC settings — diff the observed appliance against the desired
          // props and send only the members that differ.
          const observed = yield* external.getAppliance({ ApplianceArn: applianceArn });
          const observedNetwork = observed.NetworkConfiguration;
          const networkDelta: external.ApplianceNetworkConfigurationForUpdate = {
            ...(sameWire(observedNetwork.DnsServers ?? [], network.dnsServers)
              ? {}
              : { DnsServers: network.dnsServers }),
            ...(sameWire(observedNetwork.NtpServers ?? [], network.ntpServers)
              ? {}
              : { NtpServers: network.ntpServers }),
            ...(network.domainName === undefined ||
            observedNetwork.DomainName === network.domainName
              ? {}
              : { DomainName: network.domainName }),
            ...(network.searchDomains === undefined ||
            sameWire(observedNetwork.SearchDomains ?? [], network.searchDomains)
              ? {}
              : { SearchDomains: network.searchDomains }),
          };
          const delta: Omit<external.UpdateApplianceInput, "ApplianceArn"> = {
            ...(observed.ApplianceName === desiredName ? {} : { ApplianceName: desiredName }),
            ...(observed.ApplianceIamRoleArn === news.applianceIamRoleArn
              ? {}
              : { ApplianceIamRoleArn: news.applianceIamRoleArn }),
            ...(observed.NodeFaultTolerance === news.nodeFaultTolerance
              ? {}
              : { NodeFaultTolerance: news.nodeFaultTolerance }),
            ...(Object.keys(networkDelta).length === 0
              ? {}
              : { NetworkConfiguration: networkDelta }),
            ...(news.operationMode === undefined ||
            observed.ApplianceOperationMode === news.operationMode
              ? {}
              : { ApplianceOperationMode: news.operationMode }),
          };
          if (Object.keys(delta).length > 0) {
            yield* external
              .updateAppliance({ ApplianceArn: applianceArn, ...delta })
              .pipe(retryWhileRolePropagates);
          }

          // SYNC agent upgrade window — only when the prop is set.
          if (news.agentAutoUpgrade !== undefined) {
            const desiredUpgrade = news.agentAutoUpgrade
              ? {
                  EnableAutoUpgrade: true,
                  StartHourUtc: news.agentAutoUpgrade.startHourUtc,
                  EndHourUtc: news.agentAutoUpgrade.endHourUtc,
                }
              : { EnableAutoUpgrade: false };
            const observedUpgrade = yield* external.getAgentUpgradeSettings({
              ApplianceArn: applianceArn,
            });
            const inSync = desiredUpgrade.EnableAutoUpgrade
              ? sameWire(observedUpgrade, desiredUpgrade)
              : !observedUpgrade.EnableAutoUpgrade;
            if (!inSync) {
              yield* external.putAgentUpgradeSettings({
                ApplianceArn: applianceArn,
                ...desiredUpgrade,
              });
            }
          }

          // SYNC tags — against observed cloud tags (adoption-safe).
          yield* syncExternalTags(applianceArn, id, news.tags);

          yield* session.note(applianceArn);
          return yield* toAttributes(yield* external.getAppliance({ ApplianceArn: applianceArn }));
        }),
        delete: Effect.fn(function* ({ olds, output }) {
          const live = yield* getLiveAppliance(output.applianceArn);
          if (!live) return;
          const forcible =
            live.ApplianceManagementStatus === "DISCONNECTED" ||
            live.ApplianceManagementStatus === "DELETE_FAILED";
          yield* external
            .deleteAppliance({
              ApplianceArn: output.applianceArn,
              ...(olds?.forceDelete && forcible ? { Force: true } : {}),
            })
            .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.void));
          yield* waitUntilGone(output.applianceArn, getLiveAppliance(output.applianceArn));
        }),
      });
    }),
  );
