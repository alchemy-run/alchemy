import * as edge from "@distilled.cloud/azure/edge";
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
  waitForProvisioned,
  waitUntilGone,
} from "../Arm.ts";
import { AzureEnvironment } from "../Environment.ts";
import { replaceOnMove } from "../internal/Diff.ts";
import type { Providers } from "../Providers.ts";
import { GroupedResource } from "../StackResourceGroup.ts";
import { EDGE_WAIT, edgeState } from "./EdgeShared.ts";

export interface ConfigurationProps {
  /**
   * Resource group the configuration is created in. Changing it replaces the configuration.
   * @default the stack's resource group
   */
  resourceGroup: string;
  /**
   * Name of the configuration. If omitted, a unique name is generated from the
   * app, stage, and logical ID. Changing it replaces the configuration.
   * @default a unique name generated from the app, stage, and logical ID
   */
  name?: string;
  /**
   * Azure location of the configuration. Workload orchestration is
   * available in `eastus` and `eastus2`. Changing it replaces the configuration.
   * @default the `Azure.Location` layer, else the profile location, else `eastus`
   */
  location?: string;
  /**
   * User tags. Alchemy ownership tags (`alchemy::stack`, `alchemy::stage`,
   * `alchemy::id`) are merged in automatically.
   * @default {}
   */
  tags?: Record<string, string>;
}

export interface Configuration extends Resource<
  "Azure.Edge.Configuration",
  ConfigurationProps,
  {
    /** Name of the configuration. */
    configurationName: string;
    /** Resource group that holds the configuration. */
    resourceGroup: string;
    /** ARM resource ID of the configuration. */
    configurationId: string;
    /** Location of the configuration. */
    location: string;
    /** User tags (Alchemy ownership tags stripped). */
    tags: Record<string, string>;
  },
  never,
  Providers
> {}

/**
 * An Azure Arc workload orchestration configuration
 * (`Microsoft.Edge/configurations`). Configurations hold the configuration
 * values of a hierarchy entity (a site or target); they are linked to it
 * with an `Azure.Edge.ConfigurationReference`. See the
 * [configuration model](https://learn.microsoft.com/azure/azure-arc/workload-orchestration/configuration-model).
 *
 * :::caution
 * Changing `resourceGroup`, `name`, or `location` replaces the
 * configuration and its dynamic configurations.
 * :::
 *
 * ### Creating a Configuration
 * **Example:** Configuration referenced by a site
 * ```typescript
 * const site = yield* Azure.Edge.Site("plant");
 * const configuration = yield* Azure.Edge.Configuration("plant-config");
 * yield* Azure.Edge.ConfigurationReference("plant-config-ref", {
 *   resourceUri: site.siteId,
 *   configurationResourceId: configuration.configurationId,
 * });
 * ```
 *
 * @resource
 */
export const Configuration = GroupedResource<Configuration>("Azure.Edge.Configuration");

const getConfiguration = (
  subscriptionId: string,
  resourceGroupName: string,
  configurationName: string,
) =>
  orUndefinedIfNotFound(
    edge.GetConfiguration({
      subscriptionId,
      resourceGroupName,
      configurationName,
    }),
  );

const toAttrs = (
  resourceGroup: string,
  name: string,
  configuration: edge.GetConfigurationResponse,
): Configuration["Attributes"] => ({
  configurationName: name,
  resourceGroup,
  configurationId: configuration.id ?? "",
  location: configuration.location,
  tags: userTags(configuration.tags),
});

const configurationName = (id: string) => createPhysicalName({ id, maxLength: 61 });

export const ConfigurationProvider = () =>
  Provider.succeed(Configuration, {
    stables: ["configurationName", "resourceGroup", "configurationId", "location"],

    list: Effect.fn(function* () {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const page = yield* collectAll(edge.ListConfigurationBySubscription, { subscriptionId });
      return page.value.flatMap((configuration) => {
        const group = resourceGroupOf(configuration.id);
        return hasAnyAlchemyTag(configuration.tags) &&
          group !== undefined &&
          configuration.name !== undefined
          ? [toAttrs(group, configuration.name, configuration)]
          : [];
      });
    }),

    diff: Effect.fn(function* ({ news, output }) {
      if (output === undefined) return undefined;
      if (!isResolved(news)) return replaceOnMove(news, output, ["resourceGroup", "location"]);
      if (
        news.resourceGroup.toLowerCase() !== output.resourceGroup.toLowerCase() ||
        (news.name !== undefined &&
          news.name.toLowerCase() !== output.configurationName.toLowerCase()) ||
        (news.location !== undefined &&
          news.location.toLowerCase() !== output.location.toLowerCase())
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const resourceGroup = output?.resourceGroup ?? olds?.resourceGroup;
      if (resourceGroup === undefined) return undefined;
      const name = output?.configurationName ?? olds?.name ?? (yield* configurationName(id));
      const observed = yield* getConfiguration(subscriptionId, resourceGroup, name);
      if (observed === undefined) return undefined;
      const attrs = toAttrs(resourceGroup, name, observed);
      return (yield* isOwned(id, observed.tags)) ? attrs : Unowned(attrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const env = yield* AzureEnvironment.current;
      const { subscriptionId } = env;
      yield* ensureRegistered(subscriptionId, "Microsoft.Edge");
      const resourceGroup = news.resourceGroup;
      const name = news.name ?? output?.configurationName ?? (yield* configurationName(id));
      const tags = yield* desiredTags(id, news.tags);
      const get = getConfiguration(subscriptionId, resourceGroup, name);

      // Observe.
      const observed = yield* get;

      // Ensure, then sync tags (the configuration's only mutable aspect).
      if (observed === undefined) {
        yield* edge.ConfigurationsCreateOrUpdate({
          subscriptionId,
          resourceGroupName: resourceGroup,
          configurationName: name,
          location: news.location ?? output?.location ?? env.location,
          tags,
          properties: {},
        });
      } else if (tagsDiffer(observed.tags, tags)) {
        yield* edge.UpdateConfiguration({
          subscriptionId,
          resourceGroupName: resourceGroup,
          configurationName: name,
          tags,
        });
      }

      const fresh = yield* waitForProvisioned(
        `edge configuration ${name}`,
        get,
        edgeState,
        EDGE_WAIT,
      );
      return toAttrs(resourceGroup, name, fresh);
    }),

    delete: Effect.fn(function* ({ output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ignoreNotFound(
        edge.DeleteConfiguration({
          subscriptionId,
          resourceGroupName: output.resourceGroup,
          configurationName: output.configurationName,
        }),
      );
      yield* waitUntilGone(
        `edge configuration ${output.configurationName}`,
        getConfiguration(subscriptionId, output.resourceGroup, output.configurationName),
        EDGE_WAIT,
      );
    }),

    nuke: { dependsOn: ["Azure.Resources.ResourceGroup"] },
  });
