import * as monitor from "@distilled.cloud/azure/monitor";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import type { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import {
  collectAll,
  desiredTags,
  ensureRegistered,
  hasAnyAlchemyTag,
  ignoreNotFound,
  isOwned,
  orUndefinedIfNotFound,
  resourceGroupOf,
  tagsDiffer,
  userTags,
  waitUntilGone,
} from "../Arm.ts";
import { AzureEnvironment } from "../Environment.ts";
import { replaceOnMove } from "../internal/Diff.ts";
import type { Providers } from "../Providers.ts";
import { GroupedResource } from "../StackResourceGroup.ts";

/** An email address that gets the alert. */
export interface ActionGroupEmailReceiver {
  /** Receiver name, unique among all receivers of the group. */
  name: string;
  /** The email address. */
  emailAddress: string;
  /**
   * Send the common alert schema instead of each alert type's own payload.
   * @default false
   */
  useCommonAlertSchema?: boolean;
}

/** A phone number that gets the alert as an SMS. */
export interface ActionGroupSmsReceiver {
  /** Receiver name, unique among all receivers of the group. */
  name: string;
  /** Country calling code, e.g. `1` for the US. */
  countryCode: string;
  /** Phone number without the country code. */
  phoneNumber: string;
}

/** A phone number that gets the alert as a voice call. */
export interface ActionGroupVoiceReceiver {
  /** Receiver name, unique among all receivers of the group. */
  name: string;
  /** Country calling code, e.g. `1` for the US. */
  countryCode: string;
  /** Phone number without the country code. */
  phoneNumber: string;
}

/** A URL that gets the alert as an HTTP POST. */
export interface ActionGroupWebhookReceiver {
  /** Receiver name, unique among all receivers of the group. */
  name: string;
  /** The URL the alert is posted to. */
  serviceUri: string;
  /**
   * Send the common alert schema instead of each alert type's own payload.
   * @default false
   */
  useCommonAlertSchema?: boolean;
  /**
   * Authenticate with a Microsoft Entra token for the application
   * `identifierUri` names.
   * @default false
   */
  useAadAuth?: boolean;
  /** Object ID of the webhook's Entra application, with `useAadAuth`. */
  objectId?: string;
  /** Identifier URI of the webhook's Entra application, with `useAadAuth`. */
  identifierUri?: string;
  /** Tenant of the webhook's Entra application, with `useAadAuth`. */
  tenantId?: string;
}

/** An HTTP-triggered Azure Function that gets the alert. */
export interface ActionGroupAzureFunctionReceiver {
  /** Receiver name, unique among all receivers of the group. */
  name: string;
  /** ARM ID of the Function App. */
  functionAppResourceId: string;
  /** Name of the function in the Function App. */
  functionName: string;
  /** The function's HTTP trigger URL, with its key. */
  httpTriggerUrl: string;
  /**
   * Send the common alert schema instead of each alert type's own payload.
   * @default false
   */
  useCommonAlertSchema?: boolean;
}

/** A Logic App that gets the alert. */
export interface ActionGroupLogicAppReceiver {
  /** Receiver name, unique among all receivers of the group. */
  name: string;
  /** ARM ID of the Logic App. */
  resourceId: string;
  /** The Logic App's HTTP trigger callback URL. */
  callbackUrl: string;
  /**
   * Send the common alert schema instead of each alert type's own payload.
   * @default false
   */
  useCommonAlertSchema?: boolean;
}

/** Everyone with a built-in Azure RBAC role on the alerted resource's subscription gets an email. */
export interface ActionGroupArmRoleReceiver {
  /** Receiver name, unique among all receivers of the group. */
  name: string;
  /** Built-in role GUID, e.g. `Azure.Authorization.BuiltInRole.Owner`. */
  roleId: string;
  /**
   * Send the common alert schema instead of each alert type's own payload.
   * @default false
   */
  useCommonAlertSchema?: boolean;
}

/** An event hub that gets the alert as an event. */
export interface ActionGroupEventHubReceiver {
  /** Receiver name, unique among all receivers of the group. */
  name: string;
  /** Event Hubs namespace name. */
  eventHubNameSpace: string;
  /** Event hub name. */
  eventHubName: string;
  /** Subscription of the namespace. */
  subscriptionId: string;
  /**
   * Tenant of the namespace.
   * @default the action group's tenant
   */
  tenantId?: string;
  /**
   * Send the common alert schema instead of each alert type's own payload.
   * @default false
   */
  useCommonAlertSchema?: boolean;
}

export interface ActionGroupProps {
  /**
   * Resource group the action group is created in.
   *
   * :::caution
   * Changing it replaces the action group.
   * :::
   * @default the stack's resource group (`Azure.resourceGroup(...)`, else `<stack>-<stage>`)
   */
  resourceGroup: string;
  /**
   * Action group name, up to 260 characters.
   *
   * :::caution
   * Changing it replaces the action group.
   * :::
   * @default a name generated from the app, stage, and logical ID
   */
  name?: string;
  /**
   * Short name, up to 12 characters. SMS and voice notifications start with it.
   * @default the first 12 characters of the logical ID
   */
  shortName?: string;
  /**
   * Whether the receivers are notified. A disabled group drops every notification.
   * @default true
   */
  enabled?: boolean;
  /**
   * Email addresses to notify.
   * @default []
   */
  emailReceivers?: ActionGroupEmailReceiver[];
  /**
   * Phone numbers to text.
   * @default []
   */
  smsReceivers?: ActionGroupSmsReceiver[];
  /**
   * Phone numbers to call.
   * @default []
   */
  voiceReceivers?: ActionGroupVoiceReceiver[];
  /**
   * URLs to POST the alert to.
   * @default []
   */
  webhookReceivers?: ActionGroupWebhookReceiver[];
  /**
   * HTTP-triggered Azure Functions to call.
   * @default []
   */
  azureFunctionReceivers?: ActionGroupAzureFunctionReceiver[];
  /**
   * Logic Apps to trigger.
   * @default []
   */
  logicAppReceivers?: ActionGroupLogicAppReceiver[];
  /**
   * Built-in RBAC roles whose members get an email.
   * @default []
   */
  armRoleReceivers?: ActionGroupArmRoleReceiver[];
  /**
   * Event hubs to send the alert to.
   * @default []
   */
  eventHubReceivers?: ActionGroupEventHubReceiver[];
  /**
   * User tags. Alchemy ownership tags (`alchemy::stack`, `alchemy::stage`,
   * `alchemy::id`) are merged in automatically.
   * @default {}
   */
  tags?: Record<string, string>;
}

export interface ActionGroup extends Resource<
  "Azure.Monitor.ActionGroup",
  ActionGroupProps,
  {
    /** Name of the action group. */
    actionGroupName: string;
    /** Resource group that holds the action group. */
    resourceGroup: string;
    /** ARM resource ID of the action group, as alert rules take it. */
    actionGroupId: string;
    /** Short name. */
    shortName: string;
    /** Whether the receivers are notified. */
    enabled: boolean;
    /** User tags (Alchemy ownership tags stripped). */
    tags: Record<string, string>;
  },
  never,
  Providers
> {}

/**
 * An Azure Monitor action group (`Microsoft.Insights/actionGroups`): the list
 * of people and endpoints an alert notifies. Metric, log search, smart
 * detector and Prometheus alert rules name action groups by ARM ID, and an
 * alert processing rule can add one to every alert in a scope. Action groups
 * are global resources (location `Global`).
 *
 * :::caution[Changing `name` or `resourceGroup` replaces the action group]
 * Alert rules that name it by ID are updated to the new one.
 * :::
 *
 * @see https://learn.microsoft.com/azure/azure-monitor/alerts/action-groups
 *
 * ### Notifying People
 * **Example:** Email the on-call engineer
 * ```typescript
 * const oncall = yield* Azure.Monitor.ActionGroup("oncall", {
 *   shortName: "oncall",
 *   emailReceivers: [{ name: "primary", emailAddress: "oncall@example.com" }],
 * });
 *
 * yield* Azure.Monitor.SmartDetectorAlertRule("failures", {
 *   detector: { id: "FailureAnomaliesDetector" },
 *   scopes: [insights.componentId],
 *   severity: "Sev3",
 *   frequency: "PT1M",
 *   actionGroups: { groupIds: [oncall.actionGroupId] },
 * });
 * ```
 *
 * **Example:** Email everyone with the Owner role
 * ```typescript
 * const owners = yield* Azure.Monitor.ActionGroup("owners", {
 *   armRoleReceivers: [
 *     {
 *       name: "owners",
 *       roleId: Azure.Authorization.BuiltInRole.Owner,
 *       useCommonAlertSchema: true,
 *     },
 *   ],
 * });
 * ```
 *
 * ### Calling Code
 * **Example:** POST every alert to a webhook in the common alert schema
 * ```typescript
 * const hook = yield* Azure.Monitor.ActionGroup("hook", {
 *   webhookReceivers: [
 *     {
 *       name: "incidents",
 *       serviceUri: "https://incidents.example.com/azure",
 *       useCommonAlertSchema: true,
 *     },
 *   ],
 * });
 * ```
 *
 * @resource
 */
export const ActionGroup = GroupedResource<ActionGroup>("Azure.Monitor.ActionGroup");

const LOCATION = "Global";

const sameText = (a: string | undefined, b: string | undefined) =>
  (a ?? "").toLowerCase() === (b ?? "").toLowerCase();

const createGroupName = (id: string) =>
  createPhysicalName({ id, maxLength: 260 }).pipe(
    Effect.map((name) => name.replace(/[<>*%{}&:\\?+/#|]/g, "-")),
  );

const getGroup = (subscriptionId: string, resourceGroupName: string, actionGroupName: string) =>
  orUndefinedIfNotFound(
    monitor.GetActionGroup({ subscriptionId, resourceGroupName, actionGroupName }),
  );

const toAttrs = (
  resourceGroup: string,
  name: string,
  group: monitor.ActionGroupResource,
): ActionGroup["Attributes"] => ({
  actionGroupName: name,
  resourceGroup,
  actionGroupId: group.id ?? "",
  shortName: group.properties?.groupShortName ?? "",
  enabled: group.properties?.enabled ?? false,
  tags: userTags(group.tags),
});

const toProperties = (id: string, news: ActionGroupProps): monitor.ActionGroup => ({
  groupShortName: news.shortName ?? id.slice(0, 12),
  enabled: news.enabled ?? true,
  emailReceivers: news.emailReceivers ?? [],
  smsReceivers: news.smsReceivers ?? [],
  voiceReceivers: news.voiceReceivers ?? [],
  webhookReceivers: news.webhookReceivers ?? [],
  azureFunctionReceivers: news.azureFunctionReceivers ?? [],
  logicAppReceivers: news.logicAppReceivers ?? [],
  armRoleReceivers: news.armRoleReceivers ?? [],
  eventHubReceivers: news.eventHubReceivers ?? [],
  itsmReceivers: [],
  azureAppPushReceivers: [],
  automationRunbookReceivers: [],
});

/**
 * True when every value set in `desired` is in `observed`. Strings compare
 * case-insensitively (ARM normalizes IDs); fields Azure fills in (receiver
 * `status`) are ignored.
 */
const subsetOf = (desired: unknown, observed: unknown): boolean => {
  if (desired === undefined) return true;
  if (typeof desired === "string") {
    return typeof observed === "string" && sameText(desired, observed);
  }
  if (Array.isArray(desired)) {
    return (
      Array.isArray(observed) &&
      desired.length === observed.length &&
      desired.every((value, i) => subsetOf(value, observed[i]))
    );
  }
  if (desired !== null && typeof desired === "object") {
    if (observed === null || typeof observed !== "object") return false;
    return Object.entries(desired).every(([key, value]) =>
      subsetOf(value, (observed as Record<string, unknown>)[key]),
    );
  }
  // An unset boolean reads back as `false`.
  return desired === (observed ?? (typeof desired === "boolean" ? false : observed));
};

export const ActionGroupProvider = () =>
  Provider.succeed(ActionGroup, {
    stables: ["actionGroupName", "resourceGroup", "actionGroupId"],

    list: Effect.fn(function* () {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const page = yield* collectAll(monitor.ListActionGroupBySubscriptionId, { subscriptionId });
      return (page.value ?? []).flatMap((group) => {
        const resourceGroup = resourceGroupOf(group.id);
        return hasAnyAlchemyTag(group.tags) && resourceGroup !== undefined && group.name
          ? [toAttrs(resourceGroup, group.name, group)]
          : [];
      });
    }),

    diff: Effect.fn(function* ({ news, output }) {
      if (output === undefined) return undefined;
      if (!isResolved(news)) return replaceOnMove(news, output, ["resourceGroup"]);
      if (
        !sameText(news.resourceGroup, output.resourceGroup) ||
        (news.name !== undefined && !sameText(news.name, output.actionGroupName))
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const resourceGroup = output?.resourceGroup ?? olds?.resourceGroup;
      if (resourceGroup === undefined) return undefined;
      const name = output?.actionGroupName ?? olds?.name ?? (yield* createGroupName(id));
      const observed = yield* getGroup(subscriptionId, resourceGroup, name);
      if (observed === undefined) return undefined;
      const attrs = toAttrs(resourceGroup, name, observed);
      return (yield* isOwned(id, observed.tags)) ? attrs : Unowned(attrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ensureRegistered(subscriptionId, "Microsoft.Insights");
      const resourceGroup = news.resourceGroup;
      const name = news.name ?? output?.actionGroupName ?? (yield* createGroupName(id));
      const tags = yield* desiredTags(id, news.tags);
      const where = { subscriptionId, resourceGroupName: resourceGroup, actionGroupName: name };
      const properties = toProperties(id, news);

      // Observe.
      const observed = yield* getGroup(subscriptionId, resourceGroup, name);

      // Ensure / sync: PUT is a synchronous full-body upsert, so a missing
      // group or any receiver delta re-PUTs the whole group; a tag-only
      // delta PATCHes the tags.
      if (observed === undefined || !subsetOf(properties, observed.properties)) {
        const group = yield* monitor.ActionGroupsCreateOrUpdate({
          ...where,
          location: LOCATION,
          tags,
          properties,
        });
        return toAttrs(resourceGroup, name, group);
      }
      if (tagsDiffer(observed.tags, tags)) {
        const group = yield* monitor.UpdateActionGroup({ ...where, tags });
        return toAttrs(resourceGroup, name, group);
      }
      return toAttrs(resourceGroup, name, observed);
    }),

    delete: Effect.fn(function* ({ output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ignoreNotFound(
        monitor.DeleteActionGroup({
          subscriptionId,
          resourceGroupName: output.resourceGroup,
          actionGroupName: output.actionGroupName,
        }),
      );
      yield* waitUntilGone(
        `action group ${output.actionGroupName}`,
        getGroup(subscriptionId, output.resourceGroup, output.actionGroupName),
        { interval: "2 seconds", times: 30 },
      );
    }),

    nuke: { dependsOn: ["Azure.Resources.ResourceGroup"] },
  });
