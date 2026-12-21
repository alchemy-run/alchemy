import * as synapse from "@distilled.cloud/azure/synapse";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import type { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { ensureRegistered, orUndefinedIfNotFound } from "../Arm.ts";
import { AzureEnvironment } from "../Environment.ts";
import { replaceOnMove } from "../internal/Diff.ts";
import type { Providers } from "../Providers.ts";
import { GroupedResource } from "../StackResourceGroup.ts";
import {
  fieldsMatch,
  isWorkspaceOwnedByStack,
  type SqlPoolChildAttrs,
  sqlPoolChildMoved,
  type SqlPoolChildProps,
  sqlPoolChildRef,
  sqlPoolWhere,
  syncSetting,
} from "./common.ts";

/** The setting is a singleton named `current`. */
const SETTING_NAME = "current";

export interface SqlPoolMaintenanceWindowProps extends SqlPoolChildProps {
  /**
   * Maintenance windows. Azure requires two windows per week (one on
   * Saturday–Sunday and one Tuesday–Thursday), each 3 to 8 hours.
   */
  timeRanges: {
    /** Day of week, e.g. `Saturday`. */
    dayOfWeek: "Sunday" | "Monday" | "Tuesday" | "Wednesday" | "Thursday" | "Friday" | "Saturday";
    /** Start time (UTC) as `HH:mm:ss`, e.g. `00:00:00`. */
    startTime: string;
    /**
     * ISO 8601 duration of 3 to 8 hours in whole hours, e.g. `PT3H` or
     * `PT180M` (sent to Azure as minutes).
     */
    duration: string;
  }[];
}

export interface SqlPoolMaintenanceWindow extends Resource<
  "Azure.Synapse.SqlPoolMaintenanceWindow",
  SqlPoolMaintenanceWindowProps,
  SqlPoolChildAttrs & {
    /** ARM resource ID of the setting. */
    settingId: string;
    /** Configured maintenance windows. */
    timeRanges: synapse.MaintenanceWindowTimeRange[];
  },
  never,
  Providers
> {}

/**
 * The maintenance schedule of a dedicated SQL pool
 * (`Microsoft.Synapse/workspaces/sqlPools/maintenancewindows`) — the two weekly
 * windows in which Azure may apply updates.
 *
 * This is a singleton setting that always exists on a pool. Azure cannot
 * remove a schedule, so destroying the resource leaves the last windows in
 * place.
 *
 * :::caution
 * Changing `workspace`, `sqlPool`, or `resourceGroup` replaces the schedule.
 * :::
 *
 * @see https://learn.microsoft.com/azure/synapse-analytics/sql-data-warehouse/maintenance-scheduling
 *
 * ### Scheduling Maintenance
 * **Example:** Weekend and mid-week windows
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
 * const pool = yield* Azure.Synapse.SqlPool("dw", {
 *   workspace: workspace.workspaceName,
 *   sku: "DW100c",
 * });
 * yield* Azure.Synapse.SqlPoolMaintenanceWindow("maintenance", {
 *   workspace: workspace.workspaceName,
 *   sqlPool: pool.sqlPoolName,
 *   timeRanges: [
 *     { dayOfWeek: "Saturday", startTime: "00:00:00", duration: "PT3H" },
 *     { dayOfWeek: "Wednesday", startTime: "01:00:00", duration: "PT3H" },
 *   ],
 * });
 * ```
 *
 * @resource
 */
export const SqlPoolMaintenanceWindow = GroupedResource<SqlPoolMaintenanceWindow>(
  "Azure.Synapse.SqlPoolMaintenanceWindow",
);

type Observed = synapse.GetSqlPoolMaintenanceWindowsResponse;

const getSetting = (subscriptionId: string, ref: SqlPoolChildAttrs) =>
  orUndefinedIfNotFound(
    synapse.GetSqlPoolMaintenanceWindows({
      ...sqlPoolWhere(subscriptionId, ref),
      maintenanceWindowName: SETTING_NAME,
    }),
  );

const toAttrs = (
  ref: SqlPoolChildAttrs,
  setting: Observed,
): SqlPoolMaintenanceWindow["Attributes"] => ({
  ...ref,
  settingId: setting.id ?? "",
  timeRanges: [...(setting.properties?.timeRanges ?? [])],
});

/**
 * Canonical form of a window: Azure only accepts durations in whole
 * minutes (`PT180M`; `PT3H` is rejected with
 * `InvalidMaintenanceWindowSelection`) and reports start times as
 * `HH:mm:ss`.
 */
const normalizeRange = (
  range: synapse.MaintenanceWindowTimeRange,
): synapse.MaintenanceWindowTimeRange => {
  const match = /^PT(?:(\d+)H)?(?:(\d+)M)?$/i.exec(range.duration ?? "");
  const minutes = match === null ? undefined : Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0);
  const start = range.startTime ?? "";
  return {
    dayOfWeek: range.dayOfWeek,
    startTime: /^\d{2}:\d{2}$/.test(start) ? `${start}:00` : start,
    duration: minutes === undefined ? range.duration : `PT${minutes}M`,
  };
};

const normalizeRanges = (ranges: readonly synapse.MaintenanceWindowTimeRange[] | undefined) =>
  (ranges ?? []).map(normalizeRange);

const settingSync = (
  subscriptionId: string,
  ref: SqlPoolChildAttrs,
  desired: synapse.MaintenanceWindowsProperties,
) => ({
  label: `synapse maintenance window on sql pool ${ref.sqlPoolName}`,
  get: getSetting(subscriptionId, ref),
  matches: (setting: Observed) =>
    fieldsMatch(
      normalizeRanges(setting.properties?.timeRanges),
      normalizeRanges(desired.timeRanges),
    ),
  put: synapse.SqlPoolMaintenanceWindowsCreateOrUpdate({
    ...sqlPoolWhere(subscriptionId, ref),
    maintenanceWindowName: SETTING_NAME,
    properties: { timeRanges: normalizeRanges(desired.timeRanges) },
  }),
});

export const SqlPoolMaintenanceWindowProvider = () =>
  Provider.succeed(SqlPoolMaintenanceWindow, {
    stables: ["settingId", "workspaceName", "resourceGroup", "sqlPoolName"],

    // A per-pool singleton setting; it disappears with its pool.
    list: Effect.fn(function* () {
      return [];
    }),

    diff: Effect.fn(function* ({ news, output }) {
      if (output === undefined) return undefined;
      if (!isResolved(news)) return replaceOnMove(news, output, ["resourceGroup"]);
      if (sqlPoolChildMoved(news, output)) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const ref = sqlPoolChildRef(olds, output);
      if (ref === undefined) return undefined;
      const observed = yield* getSetting(subscriptionId, ref);
      if (observed === undefined) return undefined;
      const attrs = toAttrs(ref, observed);
      return output !== undefined ||
        (yield* isWorkspaceOwnedByStack(subscriptionId, ref.resourceGroup, ref.workspaceName))
        ? attrs
        : Unowned(attrs);
    }),

    reconcile: Effect.fn(function* ({ news }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ensureRegistered(subscriptionId, "Microsoft.Synapse");
      const ref = {
        resourceGroup: news.resourceGroup,
        workspaceName: news.workspace,
        sqlPoolName: news.sqlPool,
      };
      const fresh = yield* syncSetting(
        settingSync(subscriptionId, ref, { timeRanges: news.timeRanges }),
      );
      return toAttrs(ref, fresh);
    }),

    // The schedule cannot be removed; Azure keeps the last windows.
    delete: Effect.fn(function* () {}),

    nuke: { singleton: true },
  });
