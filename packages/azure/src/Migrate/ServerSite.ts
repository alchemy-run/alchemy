import * as migrate from "@distilled.cloud/azure/migrate";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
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
import { migrateName, settingsDiffer } from "./Common.ts";
import type { SiteAgentKeyVault, SiteServicePrincipal } from "./Types.ts";

export interface ServerSiteProps {
  /** Resource group the site is created in. Changing it replaces the site. */
  resourceGroup: string;
  /**
   * Name of the site. If omitted, a unique name is generated from the app,
   * stage, and logical ID. Changing it replaces the site.
   * @default a unique name generated from the app, stage, and logical ID
   */
  name?: string;
  /**
   * Azure location of the site. Azure Migrate serves a fixed set of
   * geographies (e.g. `centralus`, `westus2`, `westeurope`; not `eastus`).
   * Changing it replaces the site.
   * @default the `Azure.Location` layer, else the profile location
   */
  location?: string;
  /**
   * Name of the Azure Migrate appliance that reports to this site. Azure
   * fixes it once the site exists, so setting or changing it replaces the
   * site; leaving it out keeps whatever the appliance registered.
   * @default none
   */
  applianceName?: string;
  /**
   * ARM ID of the `Migrate.Solution` (discovery tool) that tracks this site.
   * @default none
   */
  discoverySolutionId?: string;
  /**
   * Microsoft Entra application the appliance authenticates with.
   * @default none
   */
  servicePrincipalIdentityDetails?: SiteServicePrincipal;
  /**
   * Key Vault the appliance agent stores its secrets in.
   * @default none
   */
  agentDetails?: SiteAgentKeyVault;
  /**
   * User tags. Alchemy ownership tags (`alchemy::stack`, `alchemy::stage`,
   * `alchemy::id`) are merged in automatically.
   * @default {}
   */
  tags?: Record<string, string>;
}

export interface ServerSite extends Resource<
  "Azure.Migrate.ServerSite",
  ServerSiteProps,
  {
    /** Name of the site. */
    siteName: string;
    /** Resource group that holds the site. */
    resourceGroup: string;
    /** ARM resource ID of the site; use it as a collector's `discoverySiteId`. */
    siteId: string;
    /** Location of the site. */
    location: string;
    /** Discovery service endpoint the appliance reports to. */
    serviceEndpoint: string;
    /**
     * ID of the appliance agent Azure assigned to the site. Assessment
     * collectors register with it as their `agentId`.
     */
    agentId: string;
    /** Name of the appliance reporting to the site, if set. */
    applianceName: string | undefined;
    /** User tags (Alchemy ownership tags stripped). */
    tags: Record<string, string>;
  },
  never,
  Providers
> {}

/**
 * An Azure Migrate physical-server discovery site (`Microsoft.OffAzure/serverSites`) — the discovery container an
 * on-premises Azure Migrate appliance reports physical or other-cloud server inventory to.
 *
 * See the [Azure documentation](https://learn.microsoft.com/azure/migrate/how-to-set-up-appliance-physical).
 *
 * :::caution
 * Azure fixes the appliance name once the site exists. Setting or changing
 * `applianceName`, or changing `name`, `location`, or `resourceGroup`,
 * replaces the site.
 * :::
 *
 * ### Creating a Site
 * **Example:** Discovery site
 * ```typescript
 * const site = yield* Azure.Migrate.ServerSite("servers", {
 *   location: "centralus",
 * });
 * ```
 *
 * ### Registering an Appliance
 * **Example:** Site with an appliance and its service principal
 * ```typescript
 * const site = yield* Azure.Migrate.ServerSite("servers", {
 *   location: "centralus",
 *   applianceName: "onprem-appliance",
 *   servicePrincipalIdentityDetails: {
 *     tenantId: "<tenant-id>",
 *     applicationId: "<app-id>",
 *     objectId: "<object-id>",
 *     audience: "<app-id>",
 *     aadAuthority: "https://login.windows.net/<tenant-id>",
 *   },
 * });
 * ```
 *
 * @resource
 */
export const ServerSite = GroupedResource<ServerSite>("Azure.Migrate.ServerSite");

type ObservedServerSite = migrate.GetServerSitesControllerResponse;

export const getServerSite = (
  subscriptionId: string,
  resourceGroupName: string,
  siteName: string,
) =>
  orUndefinedIfNotFound(
    migrate.GetServerSitesController({
      subscriptionId,
      resourceGroupName,
      siteName,
    }),
  );

const toAttrs = (
  resourceGroup: string,
  name: string,
  site: ObservedServerSite,
): ServerSite["Attributes"] => ({
  siteName: name,
  resourceGroup,
  siteId: site.id ?? "",
  location: site.location,
  serviceEndpoint: site.properties?.serviceEndpoint ?? "",
  agentId: site.properties?.agentDetails?.id ?? "",
  applianceName: site.properties?.applianceName ?? undefined,
  tags: userTags(site.tags),
});

const desiredProperties = (news: ServerSiteProps) => ({
  applianceName: news.applianceName,
  discoverySolutionId: news.discoverySolutionId,
  servicePrincipalIdentityDetails: news.servicePrincipalIdentityDetails,
  agentDetails: news.agentDetails,
});

// The service does not echo the certificate back; never diff on it.
const comparable = (properties: ReturnType<typeof desiredProperties>) => ({
  ...properties,
  servicePrincipalIdentityDetails:
    properties.servicePrincipalIdentityDetails === undefined
      ? undefined
      : {
          ...properties.servicePrincipalIdentityDetails,
          rawCertData: undefined,
        },
});

export const ServerSiteProvider = () =>
  Provider.succeed(ServerSite, {
    stables: ["siteName", "resourceGroup", "siteId", "location", "agentId"],

    list: Effect.fn(function* () {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const page = yield* collectAll(migrate.ListServerSitesControllerBySubscription, {
        subscriptionId,
      });
      return (page.value ?? []).flatMap((site) => {
        const group = resourceGroupOf(site.id);
        return hasAnyAlchemyTag(site.tags) && group !== undefined && site.name !== undefined
          ? [toAttrs(group, site.name, site)]
          : [];
      });
    }),

    diff: Effect.fn(function* ({ news, output }) {
      if (output === undefined) return undefined;
      if (!isResolved(news)) return replaceOnMove(news, output, ["resourceGroup", "location"]);
      if (
        news.resourceGroup.toLowerCase() !== output.resourceGroup.toLowerCase() ||
        (news.name !== undefined && news.name.toLowerCase() !== output.siteName.toLowerCase()) ||
        (news.location !== undefined &&
          news.location.toLowerCase() !== output.location.toLowerCase()) ||
        // Azure rejects a PUT that changes the appliance name ("is different
        // from already present").
        (news.applianceName !== undefined && news.applianceName !== output.applianceName)
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const resourceGroup = output?.resourceGroup ?? olds?.resourceGroup;
      if (resourceGroup === undefined) return undefined;
      const name = output?.siteName ?? olds?.name ?? (yield* migrateName(id));
      const observed = yield* getServerSite(subscriptionId, resourceGroup, name);
      if (observed === undefined) return undefined;
      const attrs = toAttrs(resourceGroup, name, observed);
      return (yield* isOwned(id, observed.tags)) ? attrs : Unowned(attrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const env = yield* AzureEnvironment.current;
      const { subscriptionId } = env;
      yield* ensureRegistered(subscriptionId, "Microsoft.OffAzure");
      const resourceGroup = news.resourceGroup;
      const name = news.name ?? output?.siteName ?? (yield* migrateName(id));
      const location = news.location ?? output?.location ?? env.location;
      const tags = yield* desiredTags(id, news.tags);
      const properties = desiredProperties(news);
      const get = getServerSite(subscriptionId, resourceGroup, name);

      // Observe.
      const observed = yield* get;

      // Ensure + sync: the PUT is a create-or-update of the whole site.
      if (
        observed === undefined ||
        tagsDiffer(observed.tags, tags) ||
        settingsDiffer(comparable(properties), observed.properties)
      ) {
        yield* migrate.CreateServerSitesController({
          subscriptionId,
          resourceGroupName: resourceGroup,
          siteName: name,
          location: observed?.location ?? location,
          tags,
          properties,
        });
      }

      const fresh = yield* waitForProvisioned(
        `physical-server discovery site ${name}`,
        get,
        (site) => site.properties?.provisioningState,
      );
      return toAttrs(resourceGroup, name, fresh);
    }),

    delete: Effect.fn(function* ({ output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ignoreNotFound(
        migrate.DeleteServerSitesController({
          subscriptionId,
          resourceGroupName: output.resourceGroup,
          siteName: output.siteName,
        }),
      );
      yield* waitUntilGone(
        `physical-server discovery site ${output.siteName}`,
        getServerSite(subscriptionId, output.resourceGroup, output.siteName),
      );
    }),

    nuke: { dependsOn: ["Azure.Resources.ResourceGroup"] },
  });
