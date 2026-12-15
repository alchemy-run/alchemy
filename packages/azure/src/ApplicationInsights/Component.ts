import * as applicationinsights from "@distilled.cloud/azure/applicationinsights";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import type { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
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
  waitForProvisioned,
  waitUntilGone,
} from "../Arm.ts";
import { AzureEnvironment } from "../Environment.ts";
import type { Providers } from "../Providers.ts";
import { GroupedResource } from "../StackResourceGroup.ts";

export interface ComponentProps {
  /**
   * Resource group the component is created in.
   *
   * :::caution
   * Changing it replaces the component.
   * :::
   * @default the stack's resource group (`Azure.resourceGroup(...)`, else `<stack>-<stage>`)
   */
  resourceGroup: string;
  /**
   * Component name, up to 255 characters.
   *
   * :::caution
   * Changing it replaces the component.
   * :::
   * @default a name generated from the app, stage, and logical ID
   */
  name?: string;
  /**
   * Azure location of the component.
   *
   * :::caution
   * Changing it replaces the component.
   * :::
   * @default the `Azure.Location` layer, else the profile location, else `eastus`
   */
  location?: string;
  /**
   * ARM ID of the Log Analytics workspace the component stores its
   * telemetry in (`workspace.workspaceId`). Requests, traces, exceptions
   * and dependencies land in its `AppRequests`, `AppTraces`,
   * `AppExceptions` and `AppDependencies` tables.
   */
  workspace: string;
  /**
   * Type of application: `web` or `other`.
   * @default "web"
   */
  applicationType?: "web" | "other";
  /**
   * Days to keep telemetry: 30, 60, 90, 120, 180, 270, 365, 550 or 730.
   * @default 90
   */
  retentionInDays?: number;
  /**
   * Percentage of telemetry the service keeps (ingestion sampling).
   * @default 100
   */
  samplingPercentage?: number;
  /**
   * Store client IP addresses instead of masking them.
   * @default false
   */
  disableIpMasking?: boolean;
  /**
   * Accept only telemetry sent with a Microsoft Entra token, not the
   * instrumentation key alone. Senders then need the **Monitoring Metrics
   * Publisher** role on the component.
   * @default false
   */
  disableLocalAuth?: boolean;
  /**
   * Whether telemetry can be sent over the public internet.
   * @default "Enabled"
   */
  publicNetworkAccessForIngestion?: "Enabled" | "Disabled";
  /**
   * Whether telemetry can be queried over the public internet.
   * @default "Enabled"
   */
  publicNetworkAccessForQuery?: "Enabled" | "Disabled";
  /**
   * User tags. Alchemy ownership tags (`alchemy::stack`, `alchemy::stage`,
   * `alchemy::id`) are merged in automatically.
   * @default {}
   */
  tags?: Record<string, string>;
}

export interface Component extends Resource<
  "Azure.ApplicationInsights.Component",
  ComponentProps,
  {
    /** Name of the component. */
    componentName: string;
    /** Resource group that holds the component. */
    resourceGroup: string;
    /** ARM resource ID of the component, as alert rules and smart detectors take it. */
    componentId: string;
    /** Application ID, used by the Application Insights query API. */
    appId: string;
    /** Azure location. */
    location: string;
    /** ARM ID of the Log Analytics workspace the component stores telemetry in. */
    workspace: string;
    /** Instrumentation key. */
    instrumentationKey: string;
    /**
     * Connection string an SDK or the Functions host sends telemetry with:
     * set it as `APPLICATIONINSIGHTS_CONNECTION_STRING`.
     */
    connectionString: Redacted.Redacted<string>;
    /** User tags (Alchemy ownership tags stripped). */
    tags: Record<string, string>;
  },
  never,
  Providers
> {}

/**
 * An Application Insights component (`Microsoft.Insights/components`): the
 * application performance monitoring resource for one app. An app sends
 * requests, dependencies, exceptions, traces and custom events to it with
 * the component's connection string, and the component stores them in a
 * Log Analytics workspace. Smart detector alert rules and availability
 * tests watch a component.
 *
 * :::caution[Changing `name`, `resourceGroup`, or `location` replaces the component]
 * The new component has a new connection string and instrumentation key.
 * Telemetry already sent stays in the workspace.
 * :::
 *
 * @see https://learn.microsoft.com/azure/azure-monitor/app/app-insights-overview
 *
 * ### Creating a Component
 * **Example:** A component that stores telemetry in a workspace
 * ```typescript
 * const logs = yield* Azure.LogAnalytics.Workspace("logs", {});
 * const insights = yield* Azure.ApplicationInsights.Component("insights", {
 *   workspace: logs.workspaceId,
 * });
 * ```
 *
 * **Example:** Keep telemetry for a year and sample half of it
 * ```typescript
 * const insights = yield* Azure.ApplicationInsights.Component("insights", {
 *   workspace: logs.workspaceId,
 *   retentionInDays: 365,
 *   samplingPercentage: 50,
 * });
 * ```
 *
 * ### Sending Telemetry
 * **Example:** Send a Function App's telemetry to the component
 * ```typescript
 * const api = yield* Azure.Functions.Function("Api", {
 *   main: "./src/api.ts",
 *   env: {
 *     APPLICATIONINSIGHTS_CONNECTION_STRING: insights.connectionString,
 *   },
 * });
 * ```
 *
 * ### Alerting on Anomalies
 * **Example:** Notify an action group about failure anomalies
 * ```typescript
 * const oncall = yield* Azure.Monitor.ActionGroup("oncall", {
 *   emailReceivers: [{ name: "primary", emailAddress: "oncall@example.com" }],
 * });
 * yield* Azure.Monitor.SmartDetectorAlertRule("failures", {
 *   detector: { id: "FailureAnomaliesDetector" },
 *   scopes: [insights.componentId],
 *   severity: "Sev3",
 *   frequency: "PT1M",
 *   actionGroups: { groupIds: [oncall.actionGroupId] },
 * });
 * ```
 *
 * @resource
 */
export const Component = GroupedResource<Component>("Azure.ApplicationInsights.Component");

const sameText = (a: string | undefined, b: string | undefined) =>
  (a ?? "").toLowerCase() === (b ?? "").toLowerCase();

const sameLocation = (a: string, b: string) =>
  sameText(a.replaceAll(" ", ""), b.replaceAll(" ", ""));

const createComponentName = (id: string) =>
  createPhysicalName({ id, maxLength: 255 }).pipe(
    Effect.map((name) => name.replace(/[<>*%{}&:\\?+/#|]/g, "-")),
  );

const getComponent = (subscriptionId: string, resourceGroupName: string, resourceName: string) =>
  orUndefinedIfNotFound(
    applicationinsights.GetComponent({ subscriptionId, resourceGroupName, resourceName }),
  );

const secret = (value: string | Redacted.Redacted<string> | undefined) =>
  value === undefined
    ? Redacted.make("")
    : Redacted.isRedacted(value)
      ? value
      : Redacted.make(value);

const toAttrs = (
  resourceGroup: string,
  name: string,
  component: applicationinsights.ApplicationInsightsComponent,
): Component["Attributes"] => ({
  componentName: name,
  resourceGroup,
  componentId: component.id ?? "",
  appId: component.properties?.AppId ?? "",
  location: component.location,
  workspace: component.properties?.WorkspaceResourceId ?? "",
  instrumentationKey: component.properties?.InstrumentationKey ?? "",
  connectionString: secret(component.properties?.ConnectionString),
  tags: userTags(component.tags),
});

/** The properties a PUT sets, from props. */
const toProperties = (
  news: ComponentProps,
): applicationinsights.ApplicationInsightsComponentPropertiesInput => ({
  Application_Type: news.applicationType ?? "web",
  Flow_Type: "Bluefield",
  Request_Source: "rest",
  WorkspaceResourceId: news.workspace,
  RetentionInDays: news.retentionInDays ?? 90,
  SamplingPercentage: news.samplingPercentage,
  DisableIpMasking: news.disableIpMasking ?? false,
  DisableLocalAuth: news.disableLocalAuth ?? false,
  publicNetworkAccessForIngestion: news.publicNetworkAccessForIngestion ?? "Enabled",
  publicNetworkAccessForQuery: news.publicNetworkAccessForQuery ?? "Enabled",
});

/** Whether the observed component has every property `news` sets. */
const propertiesMatch = (
  news: ComponentProps,
  observed: applicationinsights.ApplicationInsightsComponentProperties | undefined,
) =>
  observed !== undefined &&
  sameText(observed.Application_Type, news.applicationType ?? "web") &&
  sameText(observed.WorkspaceResourceId, news.workspace) &&
  (observed.RetentionInDays ?? 90) === (news.retentionInDays ?? 90) &&
  (observed.SamplingPercentage ?? 100) === (news.samplingPercentage ?? 100) &&
  (observed.DisableIpMasking ?? false) === (news.disableIpMasking ?? false) &&
  (observed.DisableLocalAuth ?? false) === (news.disableLocalAuth ?? false) &&
  sameText(
    observed.publicNetworkAccessForIngestion ?? "Enabled",
    news.publicNetworkAccessForIngestion ?? "Enabled",
  ) &&
  sameText(
    observed.publicNetworkAccessForQuery ?? "Enabled",
    news.publicNetworkAccessForQuery ?? "Enabled",
  );

export const ComponentProvider = () =>
  Provider.succeed(Component, {
    stables: [
      "componentName",
      "resourceGroup",
      "componentId",
      "appId",
      "location",
      "instrumentationKey",
      "connectionString",
    ],

    list: Effect.fn(function* () {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const page = yield* collectAll(applicationinsights.ListComponents, { subscriptionId });
      return (page.value ?? []).flatMap((component) => {
        const resourceGroup = resourceGroupOf(component.id);
        return hasAnyAlchemyTag(component.tags) && resourceGroup !== undefined && component.name
          ? [toAttrs(resourceGroup, component.name, component)]
          : [];
      });
    }),

    diff: Effect.fn(function* ({ news, output }) {
      if (!isResolved(news) || output === undefined) return undefined;
      if (
        !sameText(news.resourceGroup, output.resourceGroup) ||
        (news.name !== undefined && !sameText(news.name, output.componentName)) ||
        (news.location !== undefined && !sameLocation(news.location, output.location))
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const resourceGroup = output?.resourceGroup ?? olds?.resourceGroup;
      if (resourceGroup === undefined) return undefined;
      const name = output?.componentName ?? olds?.name ?? (yield* createComponentName(id));
      const observed = yield* getComponent(subscriptionId, resourceGroup, name);
      if (observed === undefined) return undefined;
      const attrs = toAttrs(resourceGroup, name, observed);
      return (yield* isOwned(id, observed.tags)) ? attrs : Unowned(attrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const env = yield* AzureEnvironment.current;
      const { subscriptionId } = env;
      yield* ensureRegistered(subscriptionId, "Microsoft.Insights");
      const resourceGroup = news.resourceGroup;
      const name = news.name ?? output?.componentName ?? (yield* createComponentName(id));
      const tags = yield* desiredTags(id, news.tags);
      const where = { subscriptionId, resourceGroupName: resourceGroup, resourceName: name };
      const get = getComponent(subscriptionId, resourceGroup, name);

      // Observe.
      const observed = yield* get;

      // Ensure / sync: PUT is a full-body upsert (it keeps the
      // instrumentation key and app ID), so a missing component or any
      // property delta re-PUTs it; a tag-only delta PATCHes the tags.
      if (observed === undefined || !propertiesMatch(news, observed.properties)) {
        yield* applicationinsights.ComponentsCreateOrUpdate({
          ...where,
          location: observed?.location ?? news.location ?? output?.location ?? env.location,
          kind: observed?.kind ?? "web",
          tags,
          properties: toProperties(news),
        });
      } else if (tagsDiffer(observed.tags, tags)) {
        yield* applicationinsights.UpdateComponentTags({ ...where, tags });
      }

      const final = yield* waitForProvisioned(
        `Application Insights component ${name}`,
        get,
        (component) => component.properties?.provisioningState,
        { interval: "2 seconds", times: 30 },
      );
      return toAttrs(resourceGroup, name, final);
    }),

    delete: Effect.fn(function* ({ output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ignoreNotFound(
        applicationinsights.DeleteComponent({
          subscriptionId,
          resourceGroupName: output.resourceGroup,
          resourceName: output.componentName,
        }),
      );
      yield* waitUntilGone(
        `Application Insights component ${output.componentName}`,
        getComponent(subscriptionId, output.resourceGroup, output.componentName),
        { interval: "2 seconds", times: 30 },
      );
    }),

    nuke: { dependsOn: ["Azure.Resources.ResourceGroup"] },
  });
