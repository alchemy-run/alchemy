import * as eventhub from "@distilled.cloud/azure/eventhub";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import type { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import {
  ensureRegistered,
  ignoreNotFound,
  orUndefinedIfNotFound,
  waitForProvisioned,
  waitUntilGone,
} from "../Arm.ts";
import { AzureEnvironment } from "../Environment.ts";
import { replaceOnMove } from "../internal/Diff.ts";
import type { Providers } from "../Providers.ts";
import { GroupedResource } from "../StackResourceGroup.ts";
import { createNamespaceName, namespaceOwnedByStage } from "./Common.ts";

export interface DisasterRecoveryConfigProps {
  /**
   * Resource group of the primary namespace.
   *
   * :::caution
   * Changing it replaces the pairing.
   * :::
   * @default the stack's resource group (`Azure.resourceGroup(...)`, else `<stack>-<stage>`)
   */
  resourceGroup: string;
  /**
   * Name of the primary namespace, e.g. `primary.namespaceName`.
   *
   * :::caution
   * Changing it replaces the pairing.
   * :::
   */
  namespace: string;
  /**
   * Geo-DR alias: the stable DNS name (`{alias}.servicebus.windows.net`)
   * clients connect to. 6-50 letters, digits, and hyphens, globally unique.
   *
   * :::caution
   * Changing it replaces the pairing.
   * :::
   * @default a name generated from the app, stage, and logical ID
   */
  alias?: string;
  /**
   * ARM resource ID of the secondary namespace, e.g.
   * `secondary.namespaceId`. It must be in another region, on the same
   * tier, and empty when you pair it.
   *
   * :::caution
   * Changing it replaces the pairing.
   * :::
   */
  partnerNamespace: string;
  /**
   * Alternate name, required only when the alias equals the primary
   * namespace name.
   *
   * :::caution
   * Changing it replaces the pairing.
   * :::
   * @default none
   */
  alternateName?: string;
}

export interface DisasterRecoveryConfig extends Resource<
  "Azure.EventHub.DisasterRecoveryConfig",
  DisasterRecoveryConfigProps,
  {
    /** Geo-DR alias name. */
    alias: string;
    /** ARM resource ID of the alias on the primary namespace. */
    disasterRecoveryConfigId: string;
    /** Primary namespace name. */
    namespace: string;
    /** Resource group of the primary namespace. */
    resourceGroup: string;
    /** ARM resource ID of the secondary namespace. */
    partnerNamespace: string;
    /** Alternate name, if any. */
    alternateName: string | undefined;
    /** Provisioning state of the pairing (`Accepted`, `Succeeded`, `Failed`). */
    provisioningState: string | undefined;
    /** Role of the primary namespace (`Primary`, `PrimaryNotReplicating`, `Secondary`). */
    role: string | undefined;
    /** Entities still waiting to replicate to the secondary. */
    pendingReplicationOperationsCount: number | undefined;
  },
  never,
  Providers
> {}

/**
 * An Event Hubs Geo-disaster recovery pairing
 * (`Microsoft.EventHub/namespaces/disasterRecoveryConfigs`): an alias that
 * pairs a primary namespace with an empty secondary namespace in another
 * region and replicates metadata (event hubs, consumer groups, settings) to
 * it. Events are not replicated. Clients connect through the alias, which
 * keeps pointing at the active namespace after a failover.
 *
 * Deleting the resource breaks the pairing first (both namespaces keep
 * their entities) and then removes the alias.
 *
 * Pairings have no tags. Alchemy treats one as owned when its primary
 * namespace carries this stack's ownership tags.
 *
 * :::caution[Changing `alias`, `namespace`, `partnerNamespace`, `alternateName`, or `resourceGroup` replaces the pairing]
 * A namespace can be in one pairing at a time, so Alchemy breaks and
 * deletes the old pairing first, then creates the new one. Clients that use
 * the old alias stop resolving until the new pairing exists.
 * :::
 *
 * :::caution[Needs two `Standard` (or higher) namespaces]
 * Both namespaces must be on the same tier, `Standard` or higher, in
 * different regions. The secondary must be empty when you pair it.
 * :::
 *
 * @see https://learn.microsoft.com/azure/event-hubs/event-hubs-geo-dr
 *
 * ### Pairing Two Namespaces
 * **Example:** Primary in East US, secondary in West US 2
 * ```typescript
 * const primary = yield* Azure.EventHub.Namespace("Primary", {
 *   location: "eastus",
 *   sku: "Standard",
 * });
 * const secondary = yield* Azure.EventHub.Namespace("Secondary", {
 *   location: "westus2",
 *   sku: "Standard",
 * });
 * const geoDr = yield* Azure.EventHub.DisasterRecoveryConfig("GeoDr", {
 *   namespace: primary.namespaceName,
 *   partnerNamespace: secondary.namespaceId,
 * });
 * ```
 *
 * @resource
 */
export const DisasterRecoveryConfig = GroupedResource<DisasterRecoveryConfig>(
  "Azure.EventHub.DisasterRecoveryConfig",
);

const getConfig = (
  subscriptionId: string,
  resourceGroupName: string,
  namespaceName: string,
  alias: string,
) =>
  orUndefinedIfNotFound(
    eventhub.GetDisasterRecoveryConfig({
      subscriptionId,
      resourceGroupName,
      namespaceName,
      alias,
    }),
  );

type ObservedConfig = eventhub.GetDisasterRecoveryConfigResponse;

const toAttrs = (
  resourceGroup: string,
  namespace: string,
  alias: string,
  config: ObservedConfig,
): DisasterRecoveryConfig["Attributes"] => ({
  alias,
  disasterRecoveryConfigId: config.id ?? "",
  namespace,
  resourceGroup,
  partnerNamespace: config.properties?.partnerNamespace ?? "",
  alternateName: config.properties?.alternateName,
  provisioningState: config.properties?.provisioningState,
  role: config.properties?.role,
  pendingReplicationOperationsCount: config.properties?.pendingReplicationOperationsCount,
});

/**
 * Poll until the pairing has settled: provisioning finished and, when
 * `role` is given, the primary reports that role.
 */
const waitForRole = (
  description: string,
  get: ReturnType<typeof getConfig>,
  role: string | undefined,
) =>
  waitForProvisioned(
    description,
    get,
    (config) => {
      const state = config.properties?.provisioningState;
      if (state !== undefined && state !== "Succeeded") return state;
      if (role !== undefined && config.properties?.role !== role) {
        return "Accepted";
      }
      return "Succeeded";
    },
    { interval: "5 seconds", times: 60 },
  );

const breakPairing = (
  subscriptionId: string,
  resourceGroupName: string,
  namespaceName: string,
  alias: string,
) =>
  eventhub
    .DisasterRecoveryConfigsBreakPairing({
      subscriptionId,
      resourceGroupName,
      namespaceName,
      alias,
    })
    .pipe(
      Effect.andThen(
        waitForRole(
          `geo-DR alias ${alias} (break pairing)`,
          getConfig(subscriptionId, resourceGroupName, namespaceName, alias),
          "PrimaryNotReplicating",
        ),
      ),
    );

const sameId = (a: string | undefined, b: string | undefined) =>
  (a ?? "").toLowerCase() === (b ?? "").toLowerCase();

export const DisasterRecoveryConfigProvider = () =>
  Provider.succeed(DisasterRecoveryConfig, {
    stables: [
      "alias",
      "disasterRecoveryConfigId",
      "namespace",
      "resourceGroup",
      "partnerNamespace",
      "alternateName",
    ],

    // Aliases live inside a namespace; nuke removes them with it.
    list: Effect.fn(function* () {
      return [];
    }),

    diff: Effect.fn(function* ({ news, output }) {
      if (output === undefined) return undefined;
      if (!isResolved(news))
        return replaceOnMove(news, output, ["resourceGroup"], { deleteFirst: true });
      if (
        news.resourceGroup.toLowerCase() !== output.resourceGroup.toLowerCase() ||
        news.namespace.toLowerCase() !== output.namespace.toLowerCase() ||
        (news.alias !== undefined && news.alias.toLowerCase() !== output.alias.toLowerCase()) ||
        !sameId(news.partnerNamespace, output.partnerNamespace) ||
        (news.alternateName ?? "") !== (output.alternateName ?? "")
      ) {
        // A namespace can be in only one pairing at a time.
        return { action: "replace", deleteFirst: true } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const resourceGroup = output?.resourceGroup ?? olds?.resourceGroup;
      const namespace = output?.namespace ?? olds?.namespace;
      if (resourceGroup === undefined || namespace === undefined) {
        return undefined;
      }
      const alias = output?.alias ?? olds?.alias ?? (yield* createNamespaceName(id));
      const observed = yield* getConfig(subscriptionId, resourceGroup, namespace, alias);
      if (observed === undefined) return undefined;
      const attrs = toAttrs(resourceGroup, namespace, alias, observed);
      return (yield* namespaceOwnedByStage(subscriptionId, resourceGroup, namespace))
        ? attrs
        : Unowned(attrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ensureRegistered(subscriptionId, "Microsoft.EventHub");
      const { resourceGroup, namespace, partnerNamespace } = news;
      const alias = news.alias ?? output?.alias ?? (yield* createNamespaceName(id));
      const get = getConfig(subscriptionId, resourceGroup, namespace, alias);

      // Observe; let an in-flight pairing operation settle first.
      let observed = yield* get;
      if (observed !== undefined && observed.properties?.provisioningState === "Accepted") {
        observed = yield* waitForRole(`geo-DR alias ${alias}`, get, undefined);
      }

      // An alias paired with a different secondary (adoption) must be
      // broken before it can be re-paired.
      if (
        observed?.properties?.role === "Primary" &&
        !sameId(observed.properties.partnerNamespace, partnerNamespace)
      ) {
        observed = yield* breakPairing(subscriptionId, resourceGroup, namespace, alias);
      }

      // Ensure: create the alias, or re-pair a broken one.
      if (
        observed === undefined ||
        observed.properties?.role !== "Primary" ||
        !sameId(observed.properties.partnerNamespace, partnerNamespace)
      ) {
        yield* eventhub.DisasterRecoveryConfigsCreateOrUpdate({
          subscriptionId,
          resourceGroupName: resourceGroup,
          namespaceName: namespace,
          alias,
          properties: {
            partnerNamespace,
            alternateName: news.alternateName,
          },
        });
      }

      // Pairing is asynchronous; block until replication is established.
      const fresh = yield* waitForRole(`geo-DR alias ${alias}`, get, "Primary");
      return toAttrs(resourceGroup, namespace, alias, fresh);
    }),

    delete: Effect.fn(function* ({ output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const { resourceGroup, namespace, alias } = output;
      const get = getConfig(subscriptionId, resourceGroup, namespace, alias);
      let observed = yield* get;
      if (observed === undefined) return;
      if (observed.properties?.provisioningState === "Accepted") {
        observed = yield* waitForRole(`geo-DR alias ${alias}`, get, undefined);
      }
      // The alias can only be deleted once the pairing is broken.
      if (observed.properties?.role === "Primary") {
        yield* breakPairing(subscriptionId, resourceGroup, namespace, alias);
      }
      yield* ignoreNotFound(
        eventhub.DeleteDisasterRecoveryConfig({
          subscriptionId,
          resourceGroupName: resourceGroup,
          namespaceName: namespace,
          alias,
        }),
      );
      yield* waitUntilGone(`geo-DR alias ${alias}`, get, {
        interval: "5 seconds",
        times: 60,
      });
    }),

    nuke: {
      dependsOn: ["Azure.EventHub.Namespace", "Azure.Resources.ResourceGroup"],
    },
  });
