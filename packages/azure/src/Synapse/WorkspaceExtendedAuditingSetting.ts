import * as synapse from "@distilled.cloud/azure/synapse";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import type { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import { ensureRegistered, orUndefinedIfNotFound } from "../Arm.ts";
import { AzureEnvironment } from "../Environment.ts";
import { replaceOnMove } from "../internal/Diff.ts";
import type { Providers } from "../Providers.ts";
import { GroupedResource } from "../StackResourceGroup.ts";
import {
  type AuditingSettingFields,
  auditingProperties,
  fieldsMatch,
  isWorkspaceOwnedByStack,
  lower,
  resetSetting,
  sameSecret,
  secretFingerprint,
  syncSetting,
} from "./common.ts";

/** The policy is a singleton named `default`. */
const POLICY_NAME = "default";

export interface WorkspaceExtendedAuditingSettingProps extends AuditingSettingFields {
  /**
   * Resource group of the workspace. Changing it replaces the setting.
   * @default the stack's resource group (`<stack>-<stage>`)
   */
  resourceGroup: string;
  /** Name of the Synapse workspace. Changing it replaces the setting. */
  workspace: string;
  /**
   * Also audit Microsoft support operations (DevOps auditing).
   * @default not set
   */
  isDevopsAuditEnabled?: boolean;
  /**
   * T-SQL `WHERE` clause filtering audited events, e.g.
   * `statement <> 'select 1'`.
   * @default not set
   */
  predicateExpression?: string;
}

export interface WorkspaceExtendedAuditingSetting extends Resource<
  "Azure.Synapse.WorkspaceExtendedAuditingSetting",
  WorkspaceExtendedAuditingSettingProps,
  {
    /** ARM resource ID of the policy. */
    settingId: string;
    /** Name of the workspace. */
    workspaceName: string;
    /** Resource group of the workspace. */
    resourceGroup: string;
    /** Whether auditing is enabled. */
    state: string | undefined;
    /** Audit storage endpoint. */
    storageEndpoint: string | undefined;
    /** T-SQL filter of audited events. */
    predicateExpression: string | undefined;
    /** Whether Azure Monitor is an audit target. */
    isAzureMonitorTargetEnabled: boolean | undefined;
    /** Salted fingerprint of the last storage key Alchemy set. */
    keyFingerprint: Redacted.Redacted<string> | undefined;
  },
  never,
  Providers
> {}

/**
 * Extended blob auditing for every SQL pool of a Synapse workspace
 * (`Microsoft.Synapse/workspaces/extendedAuditingSettings`) — the
 * workspace auditing policy plus a T-SQL predicate that filters which
 * events are audited. Writes to a storage account, Log Analytics, or Event
 * Hubs (via Azure Monitor).
 *
 * This is a singleton policy that always exists on a workspace.
 * Destroying the resource disables auditing.
 *
 * :::caution
 * Changing `workspace` or `resourceGroup` replaces the setting.
 * :::
 *
 * @see https://learn.microsoft.com/azure/azure-sql/database/auditing-overview
 *
 * ### Enabling Extended Auditing
 * **Example:** Audit to Azure Monitor
 * ```typescript
 * const lake = yield* Azure.Storage.StorageAccount("lake", {
 *   isHnsEnabled: true,
 * });
 * const fs = yield* Azure.Storage.BlobContainer("fs", {
 *   storageAccount: lake.storageAccountName,
 * });
 * const workspace = yield* Azure.Synapse.Workspace("ws", {
 *   defaultDataLakeStorage: {
 *     accountUrl: lake.primaryEndpoints.dfs.as<string>(),
 *     filesystem: fs.containerName,
 *   },
 * });
 * yield* Azure.Synapse.WorkspaceExtendedAuditingSetting("audit", {
 *   workspace: workspace.workspaceName,
 *   isAzureMonitorTargetEnabled: true,
 * });
 * ```
 *
 * **Example:** Filter out health probes
 * ```typescript
 * yield* Azure.Synapse.WorkspaceExtendedAuditingSetting("audit", {
 *   workspace: workspace.workspaceName,
 *   isAzureMonitorTargetEnabled: true,
 *   predicateExpression: "statement <> 'select 1'",
 * });
 * ```
 *
 * @resource
 */
export const WorkspaceExtendedAuditingSetting = GroupedResource<WorkspaceExtendedAuditingSetting>(
  "Azure.Synapse.WorkspaceExtendedAuditingSetting",
);

type ObservedPolicy = synapse.GetWorkspaceManagedSqlServerExtendedBlobAuditingPolicyResponse;

const getPolicy = (subscriptionId: string, resourceGroupName: string, workspaceName: string) =>
  orUndefinedIfNotFound(
    synapse.GetWorkspaceManagedSqlServerExtendedBlobAuditingPolicy({
      subscriptionId,
      resourceGroupName,
      workspaceName,
      blobAuditingPolicyName: POLICY_NAME,
    }),
  );

const toAttrs = (
  resourceGroup: string,
  workspaceName: string,
  policy: ObservedPolicy,
  keyFingerprint: Redacted.Redacted<string> | undefined,
): WorkspaceExtendedAuditingSetting["Attributes"] => ({
  settingId: policy.id ?? "",
  workspaceName,
  resourceGroup,
  state: policy.properties?.state,
  storageEndpoint: policy.properties?.storageEndpoint,
  predicateExpression: policy.properties?.predicateExpression,
  isAzureMonitorTargetEnabled: policy.properties?.isAzureMonitorTargetEnabled,
  keyFingerprint,
});

const settingSync = (
  subscriptionId: string,
  resourceGroup: string,
  workspace: string,
  desired: synapse.ExtendedServerBlobAuditingPolicyProperties,
  storageAccountAccessKey: Redacted.Redacted<string> | undefined,
) => ({
  label: `synapse workspace extended auditing on ${workspace}`,
  get: getPolicy(subscriptionId, resourceGroup, workspace),
  matches: (policy: ObservedPolicy) => fieldsMatch(policy.properties, desired),
  put: synapse.WorkspaceManagedSqlServerExtendedBlobAuditingPoliciesCreateOrUpdate({
    subscriptionId,
    resourceGroupName: resourceGroup,
    workspaceName: workspace,
    blobAuditingPolicyName: POLICY_NAME,
    properties: { ...desired, storageAccountAccessKey },
  }),
});

export const WorkspaceExtendedAuditingSettingProvider = () =>
  Provider.succeed(WorkspaceExtendedAuditingSetting, {
    stables: ["settingId", "workspaceName", "resourceGroup"],

    // A per-workspace singleton policy; it disappears with its workspace.
    list: Effect.fn(function* () {
      return [];
    }),

    diff: Effect.fn(function* ({ news, output }) {
      if (output === undefined) return undefined;
      if (!isResolved(news)) return replaceOnMove(news, output, ["resourceGroup"]);
      if (
        lower(news.resourceGroup) !== lower(output.resourceGroup) ||
        lower(news.workspace) !== lower(output.workspaceName)
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const resourceGroup = output?.resourceGroup ?? olds?.resourceGroup;
      const workspace = output?.workspaceName ?? olds?.workspace;
      if (resourceGroup === undefined || workspace === undefined) {
        return undefined;
      }
      const observed = yield* getPolicy(subscriptionId, resourceGroup, workspace);
      if (observed === undefined) return undefined;
      const attrs = toAttrs(resourceGroup, workspace, observed, output?.keyFingerprint);
      return output !== undefined ||
        (yield* isWorkspaceOwnedByStack(subscriptionId, resourceGroup, workspace))
        ? attrs
        : Unowned(attrs);
    }),

    reconcile: Effect.fn(function* ({ news, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ensureRegistered(subscriptionId, "Microsoft.Synapse");
      const { resourceGroup, workspace } = news;
      const fingerprint = yield* secretFingerprint(
        `${resourceGroup}/${workspace}/extended-audit`,
        news.storageAccountAccessKey,
      );
      // The key is write-only: re-send the policy when it changed.
      const keyChanged =
        news.storageAccountAccessKey !== undefined &&
        !sameSecret(fingerprint, output?.keyFingerprint);
      const sync = settingSync(
        subscriptionId,
        resourceGroup,
        workspace,
        {
          ...auditingProperties(news),
          isDevopsAuditEnabled: news.isDevopsAuditEnabled,
          predicateExpression: news.predicateExpression,
        },
        news.storageAccountAccessKey,
      );
      const observed = yield* sync.get;
      if (keyChanged && observed !== undefined && sync.matches(observed)) {
        yield* sync.put;
      }
      const fresh = yield* syncSetting(sync);
      return toAttrs(resourceGroup, workspace, fresh, fingerprint);
    }),

    delete: Effect.fn(function* ({ output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      // The policy is never removed; disable auditing.
      yield* resetSetting(
        settingSync(
          subscriptionId,
          output.resourceGroup,
          output.workspaceName,
          { state: "Disabled" },
          undefined,
        ),
      );
    }),

    nuke: { singleton: true },
  });
