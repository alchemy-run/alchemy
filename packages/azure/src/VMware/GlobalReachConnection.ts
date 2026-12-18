import * as vmware from "@distilled.cloud/azure/vmware";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import type { Resource } from "alchemy/Resource";
import { reveal } from "alchemy/Util/Redaction";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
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
import {
  AVS_NAMESPACE,
  CHILD_BUDGET,
  createAvsName,
  isPrivateCloudOwnedByStack,
  parentChanged,
  sameName,
} from "./common.ts";

export interface GlobalReachConnectionProps {
  /**
   * Resource group of the private cloud. Changing it replaces the connection.
   * @default the stack's resource group (`<stack>-<stage>`)
   */
  resourceGroup: string;
  /** Name of the private cloud. Changing it replaces the connection. */
  privateCloud: string;
  /**
   * Name of the Global Reach connection. If omitted, a unique name is generated from the app, stage, and
   * logical ID. Changing it replaces the connection.
   * @default a unique name generated from the app, stage, and logical ID
   */
  name?: string;
  /**
   * Authorization key from the peer ExpressRoute circuit. Changing it
   * replaces the connection.
   * @default not set
   */
  authorizationKey?: Redacted.Redacted<string>;
  /**
   * ID of the ExpressRoute circuit to peer with. Changing it replaces the
   * connection.
   * @default not set
   */
  peerExpressRouteCircuit?: string;
  /**
   * ID of the private cloud's ExpressRoute circuit (for a peer within the
   * same subscription). Changing it replaces the connection.
   * @default not set
   */
  expressRouteId?: string;
}

export interface GlobalReachConnection extends Resource<
  "Azure.VMware.GlobalReachConnection",
  GlobalReachConnectionProps,
  {
    /** Name of the Global Reach connection. */
    globalReachConnectionName: string;
    /** ARM resource ID of the connection. */
    globalReachConnectionResourceId: string;
    /** Resource group of the private cloud. */
    resourceGroup: string;
    /** Name of the private cloud. */
    privateCloud: string;
    /** Network carved out of the private cloud's block for Global Reach. */
    addressPrefix: string | undefined;
    /** Connection status (`Connected`, `Connecting`, `Disconnected`). */
    circuitConnectionStatus: string | undefined;
    /** ID of the peered ExpressRoute circuit. */
    peerExpressRouteCircuit: string | undefined;
    /** Provisioning state. */
    provisioningState: string | undefined;
  },
  never,
  Providers
> {}

/**
 * An ExpressRoute Global Reach connection
 * (`Microsoft.AVS/privateClouds/globalReachConnections`) between an Azure
 * VMware Solution private cloud's circuit and another (e.g. on-premises)
 * ExpressRoute circuit.
 *
 * :::caution
 * Changing `privateCloud`, `name`, `peerExpressRouteCircuit`,
 * `expressRouteId`, `authorizationKey`, or `resourceGroup` replaces the
 * connection.
 * :::
 *
 * @see https://learn.microsoft.com/azure/azure-vmware/tutorial-expressroute-global-reach-private-cloud
 *
 * ### Connecting On-Premises
 * **Example:** Peer with an on-premises circuit
 * ```typescript
 * const cloud = yield* Azure.VMware.PrivateCloud("cloud", {
 *   sku: "av36p",
 *   networkBlock: "10.175.0.0/22",
 *   clusterSize: 3,
 * });
 * yield* Azure.VMware.GlobalReachConnection("onprem", {
 *   privateCloud: cloud.privateCloudName,
 *   peerExpressRouteCircuit: `/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/network/providers/Microsoft.Network/expressRouteCircuits/onprem`,
 *   authorizationKey: yield* Config.redacted("ONPREM_CIRCUIT_AUTH_KEY"),
 * });
 * ```
 *
 * @resource
 */
export const GlobalReachConnection = GroupedResource<GlobalReachConnection>(
  "Azure.VMware.GlobalReachConnection",
);

const createName = (id: string) => createAvsName(id, 64);

const getGlobalReachConnection = (
  subscriptionId: string,
  resourceGroupName: string,
  privateCloudName: string,
  globalReachConnectionName: string,
) =>
  orUndefinedIfNotFound(
    vmware.GetGlobalReachConnection({
      subscriptionId,
      resourceGroupName,
      privateCloudName,
      globalReachConnectionName,
    }),
  );

const toAttrs = (
  resourceGroup: string,
  privateCloud: string,
  name: string,
  observed: vmware.GetGlobalReachConnectionResponse,
): GlobalReachConnection["Attributes"] => ({
  globalReachConnectionName: name,
  globalReachConnectionResourceId: observed.id ?? "",
  resourceGroup,
  privateCloud,
  addressPrefix: observed.properties?.addressPrefix,
  circuitConnectionStatus: observed.properties?.circuitConnectionStatus,
  peerExpressRouteCircuit: observed.properties?.peerExpressRouteCircuit,
  provisioningState: observed.properties?.provisioningState,
});

export const GlobalReachConnectionProvider = () =>
  Provider.succeed(GlobalReachConnection, {
    stables: [
      "globalReachConnectionName",
      "globalReachConnectionResourceId",
      "resourceGroup",
      "privateCloud",
    ],

    // Lives inside a private cloud; nuke removes it with the private cloud.
    list: Effect.fn(function* () {
      return [];
    }),

    diff: Effect.fn(function* ({ news, olds, output }) {
      if (output === undefined) return undefined;
      if (!isResolved(news)) return replaceOnMove(news, output, ["resourceGroup"]);
      if (
        parentChanged(news, output) ||
        (news.name !== undefined && news.name !== output.globalReachConnectionName) ||
        (olds !== undefined &&
          (!sameName(news.peerExpressRouteCircuit, olds.peerExpressRouteCircuit) ||
            !sameName(news.expressRouteId, olds.expressRouteId) ||
            reveal(news.authorizationKey) !== reveal(olds.authorizationKey)))
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const resourceGroup = output?.resourceGroup ?? olds?.resourceGroup;
      const privateCloud = output?.privateCloud ?? olds?.privateCloud;
      if (resourceGroup === undefined || privateCloud === undefined) {
        return undefined;
      }
      const name = output?.globalReachConnectionName ?? olds?.name ?? (yield* createName(id));
      const observed = yield* getGlobalReachConnection(
        subscriptionId,
        resourceGroup,
        privateCloud,
        name,
      );
      if (observed === undefined) return undefined;
      const attrs = toAttrs(resourceGroup, privateCloud, name, observed);
      return (yield* isPrivateCloudOwnedByStack(subscriptionId, resourceGroup, privateCloud))
        ? attrs
        : Unowned(attrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ensureRegistered(subscriptionId, AVS_NAMESPACE);
      const { resourceGroup, privateCloud } = news;
      const name = news.name ?? output?.globalReachConnectionName ?? (yield* createName(id));
      const where = {
        subscriptionId,
        resourceGroupName: resourceGroup,
        privateCloudName: privateCloud,
        globalReachConnectionName: name,
      };
      const get = getGlobalReachConnection(subscriptionId, resourceGroup, privateCloud, name);
      const wait = () =>
        waitForProvisioned(
          `AVS Global Reach connection ${name}`,
          get,
          (value) => value.properties?.provisioningState,
          CHILD_BUDGET,
        );

      // Observe.
      let observed = yield* get;

      // Ensure.
      if (observed === undefined) {
        yield* vmware.GlobalReachConnectionsCreateOrUpdate({
          ...where,
          properties: {
            authorizationKey: reveal(news.authorizationKey),
            peerExpressRouteCircuit: news.peerExpressRouteCircuit,
            expressRouteId: news.expressRouteId,
          },
        });
      }
      observed = yield* wait();

      return toAttrs(resourceGroup, privateCloud, name, observed);
    }),

    delete: Effect.fn(function* ({ output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ignoreNotFound(
        vmware.DeleteGlobalReachConnection({
          subscriptionId,
          resourceGroupName: output.resourceGroup,
          privateCloudName: output.privateCloud,
          globalReachConnectionName: output.globalReachConnectionName,
        }),
      );
      yield* waitUntilGone(
        `AVS Global Reach connection ${output.globalReachConnectionName}`,
        getGlobalReachConnection(
          subscriptionId,
          output.resourceGroup,
          output.privateCloud,
          output.globalReachConnectionName,
        ),
        CHILD_BUDGET,
      );
    }),
  });
