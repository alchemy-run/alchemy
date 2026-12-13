import * as monitor from "@distilled.cloud/azure/monitor";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { ensureRegistered, ignoreNotFound, orUndefinedIfNotFound, waitUntilGone } from "../Arm.ts";
import { AzureEnvironment } from "../Environment.ts";
import type { Providers } from "../Providers.ts";

/** A log category, or a group of them, to export. */
export interface DiagnosticLogSetting {
  /**
   * A category group: `allLogs` (every category) or `audit`. Set either it
   * or `category`.
   */
  categoryGroup?: string;
  /**
   * One log category of the resource type, e.g. `FunctionAppLogs`. Set
   * either it or `categoryGroup`.
   */
  category?: string;
  /**
   * Whether the category is exported.
   * @default true
   */
  enabled?: boolean;
}

/** A metric category to export. */
export interface DiagnosticMetricSetting {
  /** Metric category, e.g. `AllMetrics`. */
  category: string;
  /**
   * Whether the category is exported.
   * @default true
   */
  enabled?: boolean;
}

export interface DiagnosticSettingProps {
  /**
   * ARM ID of the resource whose logs and metrics are exported, e.g. a
   * Function App's or a Key Vault's ID.
   *
   * :::caution
   * Changing it replaces the setting.
   * :::
   */
  resource: string;
  /**
   * Setting name, unique on the resource.
   *
   * :::caution
   * Changing it replaces the setting.
   * :::
   * @default a name generated from the app, stage, and logical ID
   */
  name?: string;
  /**
   * ARM ID of the Log Analytics workspace to send logs and metrics to
   * (`workspace.workspaceId`). Set at least one of `workspace`,
   * `storageAccount` and `eventHubAuthorizationRule`.
   * @default not sent to a workspace
   */
  workspace?: string;
  /**
   * Write each category to its own resource-specific table (`Dedicated`)
   * instead of the shared `AzureDiagnostics` table. Only for resource
   * types that support it.
   * @default Azure's default for the resource type (the shared table)
   */
  logAnalyticsDestinationType?: "Dedicated" | "AzureDiagnostics";
  /**
   * ARM ID of a storage account to archive logs and metrics in.
   * @default not archived
   */
  storageAccount?: string;
  /**
   * ARM ID of an Event Hubs namespace authorization rule with `Send`, to
   * stream logs and metrics to.
   * @default not streamed
   */
  eventHubAuthorizationRule?: string;
  /**
   * Event hub to stream to, with `eventHubAuthorizationRule`.
   * @default a hub per category, created by Azure
   */
  eventHubName?: string;
  /**
   * Log categories to export.
   * @default [{ categoryGroup: "allLogs" }]
   */
  logs?: DiagnosticLogSetting[];
  /**
   * Metric categories to export. Not every resource type has metrics.
   * @default []
   */
  metrics?: DiagnosticMetricSetting[];
}

export interface DiagnosticSetting extends Resource<
  "Azure.Monitor.DiagnosticSetting",
  DiagnosticSettingProps,
  {
    /** Name of the setting. */
    settingName: string;
    /** ARM ID of the exported resource. */
    resource: string;
    /** ARM ID of the setting. */
    settingId: string;
    /** Log Analytics workspace the setting sends to, if any. */
    workspace: string | undefined;
  },
  never,
  Providers
> {}

/**
 * An Azure Monitor diagnostic setting
 * (`Microsoft.Insights/diagnosticSettings`): it exports a resource's
 * platform logs and metrics to a Log Analytics workspace, a storage account
 * or an event hub. Without one, Azure keeps a resource's logs nowhere you
 * can query. A resource can have up to five settings.
 *
 * Diagnostic settings are extension resources of the resource they export
 * and carry no tags. Alchemy owns a setting it created with a generated
 * name; one with a `name` you set that already exists is adopted only with
 * `--adopt`.
 *
 * :::caution[Changing `resource` or `name` replaces the setting]
 * Azure allows one setting per resource to send a category to a sink, so
 * Alchemy deletes the old setting before it creates the new one, and logs
 * in between are not exported.
 * :::
 *
 * @see https://learn.microsoft.com/azure/azure-monitor/essentials/diagnostic-settings
 *
 * ### Sending Logs to Log Analytics
 * **Example:** Export every log of a Function App
 * ```typescript
 * const logs = yield* Azure.LogAnalytics.Workspace("logs", {});
 * const api = yield* Api;
 *
 * yield* Azure.Monitor.DiagnosticSetting("ApiLogs", {
 *   resource: api.functionAppId,
 *   workspace: logs.workspaceId,
 * });
 * ```
 *
 * **Example:** Key Vault audit logs and metrics in dedicated tables
 * ```typescript
 * yield* Azure.Monitor.DiagnosticSetting("VaultAudit", {
 *   resource: vault.vaultId,
 *   workspace: logs.workspaceId,
 *   logAnalyticsDestinationType: "Dedicated",
 *   logs: [{ categoryGroup: "audit" }],
 *   metrics: [{ category: "AllMetrics" }],
 * });
 * ```
 *
 * ### Archiving
 * **Example:** Archive logs in a storage account
 * ```typescript
 * const archive = yield* Azure.Storage.StorageAccount("archive", {});
 *
 * yield* Azure.Monitor.DiagnosticSetting("Archive", {
 *   resource: vault.vaultId,
 *   storageAccount: archive.storageAccountId,
 * });
 * ```
 *
 * @resource
 */
export const DiagnosticSetting = Resource<DiagnosticSetting>("Azure.Monitor.DiagnosticSetting");

const sameText = (a: string | undefined, b: string | undefined) =>
  (a ?? "").toLowerCase() === (b ?? "").toLowerCase();

/** The path form of an ARM ID: `{resourceUri+}` takes it without the leading slash. */
const uriOf = (armId: string) => armId.replace(/^\/+/, "");

const createSettingName = (id: string) =>
  createPhysicalName({ id, maxLength: 64 }).pipe(
    Effect.map((name) => name.replace(/[<>*%{}&:\\?+/#|]/g, "-")),
  );

const getSetting = (resource: string, name: string) =>
  orUndefinedIfNotFound(monitor.GetDiagnosticSettings({ resourceUri: uriOf(resource), name }));

const toAttrs = (
  resource: string,
  name: string,
  setting: monitor.DiagnosticSettingsResource,
): DiagnosticSetting["Attributes"] => ({
  settingName: name,
  resource,
  settingId: setting.id ?? `${resource}/providers/Microsoft.Insights/diagnosticSettings/${name}`,
  workspace: setting.properties?.workspaceId || undefined,
});

const toProperties = (news: DiagnosticSettingProps): monitor.DiagnosticSettings => ({
  workspaceId: news.workspace,
  logAnalyticsDestinationType: news.logAnalyticsDestinationType,
  storageAccountId: news.storageAccount,
  eventHubAuthorizationRuleId: news.eventHubAuthorizationRule,
  eventHubName: news.eventHubName,
  logs: (news.logs ?? [{ categoryGroup: "allLogs" }]).map((log) => ({
    category: log.category,
    categoryGroup: log.categoryGroup,
    enabled: log.enabled ?? true,
  })),
  metrics: (news.metrics ?? []).map((metric) => ({
    category: metric.category,
    enabled: metric.enabled ?? true,
  })),
});

/** Whether the observed setting exports what `desired` asks for. */
const matches = (desired: monitor.DiagnosticSettings, observed: monitor.DiagnosticSettings) => {
  const enabledLogs = (settings: monitor.DiagnosticSettings) =>
    (settings.logs ?? [])
      .filter((log) => log.enabled)
      .map((log) => `${log.categoryGroup ?? ""}/${log.category ?? ""}`.toLowerCase())
      .sort()
      .join(",");
  const enabledMetrics = (settings: monitor.DiagnosticSettings) =>
    (settings.metrics ?? [])
      .filter((metric) => metric.enabled)
      .map((metric) => (metric.category ?? "").toLowerCase())
      .sort()
      .join(",");
  return (
    sameText(desired.workspaceId, observed.workspaceId) &&
    sameText(desired.storageAccountId, observed.storageAccountId) &&
    sameText(desired.eventHubAuthorizationRuleId, observed.eventHubAuthorizationRuleId) &&
    sameText(desired.eventHubName, observed.eventHubName) &&
    (desired.logAnalyticsDestinationType === undefined ||
      sameText(desired.logAnalyticsDestinationType, observed.logAnalyticsDestinationType)) &&
    enabledLogs(desired) === enabledLogs(observed) &&
    enabledMetrics(desired) === enabledMetrics(observed)
  );
};

export const DiagnosticSettingProvider = () =>
  Provider.succeed(DiagnosticSetting, {
    stables: ["settingName", "resource", "settingId"],

    // Settings carry no tags, and a generated name can only be checked
    // against a known logical ID and instance: ownership cannot be proven
    // from a list, so nothing is listed.
    list: Effect.fn(function* () {
      return [];
    }),

    diff: Effect.fn(function* ({ news, output }) {
      if (output === undefined) return undefined;
      // An unresolved resource ID means the exported resource is being replaced.
      // Azure rejects a second setting on a resource that sends a category
      // to the same sink (`ResourceConflict`), so the old setting must be
      // gone before its replacement is created.
      if (!("resource" in news) || !isResolved(news.resource)) {
        return { action: "replace", deleteFirst: true } as const;
      }
      if (!isResolved<DiagnosticSettingProps>(news)) return undefined;
      if (
        !sameText(news.resource, output.resource) ||
        (news.name !== undefined && news.name !== output.settingName)
      ) {
        return { action: "replace", deleteFirst: true } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const resource = output?.resource ?? olds?.resource;
      if (resource === undefined) return undefined;
      const name = output?.settingName ?? olds?.name ?? (yield* createSettingName(id));
      const observed = yield* getSetting(resource, name);
      if (observed === undefined) return undefined;
      const attrs = toAttrs(resource, name, observed);
      // A generated name carries this resource's instance ID; a chosen one
      // that exists before Alchemy recorded it may be someone else's.
      return output !== undefined || olds?.name === undefined ? attrs : Unowned(attrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ensureRegistered(subscriptionId, "Microsoft.Insights");
      const name = news.name ?? output?.settingName ?? (yield* createSettingName(id));
      const properties = toProperties(news);

      // Observe, then PUT the whole setting when it is missing or differs:
      // PUT is a synchronous full-body upsert.
      const observed = yield* getSetting(news.resource, name);
      if (observed !== undefined && matches(properties, observed.properties ?? {})) {
        return toAttrs(news.resource, name, observed);
      }
      const setting = yield* monitor.DiagnosticSettingsCreateOrUpdate({
        resourceUri: uriOf(news.resource),
        name,
        properties,
      });
      return toAttrs(news.resource, name, setting);
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* ignoreNotFound(
        monitor.DeleteDiagnosticSettings({
          resourceUri: uriOf(output.resource),
          name: output.settingName,
        }),
      );
      yield* waitUntilGone(
        `diagnostic setting ${output.settingName}`,
        getSetting(output.resource, output.settingName),
        { interval: "2 seconds", times: 30 },
      );
    }),
  });
