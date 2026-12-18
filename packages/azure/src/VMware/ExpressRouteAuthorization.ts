import * as vmware from "@distilled.cloud/azure/vmware";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import type { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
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

export interface ExpressRouteAuthorizationProps {
  /**
   * Resource group of the private cloud. Changing it replaces the authorization.
   * @default the stack's resource group (`<stack>-<stage>`)
   */
  resourceGroup: string;
  /** Name of the private cloud. Changing it replaces the authorization. */
  privateCloud: string;
  /**
   * Name of the authorization. If omitted, a unique name is generated from
   * the app, stage, and logical ID. Changing it replaces the authorization.
   * @default a unique name generated from the app, stage, and logical ID
   */
  name?: string;
  /**
   * ID of the ExpressRoute circuit to authorize. Changing it replaces the
   * authorization.
   * @default the private cloud's own circuit
   */
  expressRouteId?: string;
}

export interface ExpressRouteAuthorization extends Resource<
  "Azure.VMware.ExpressRouteAuthorization",
  ExpressRouteAuthorizationProps,
  {
    /** Name of the authorization. */
    authorizationName: string;
    /** ARM resource ID of the authorization. */
    authorizationResourceId: string;
    /** Resource group of the private cloud. */
    resourceGroup: string;
    /** Name of the private cloud. */
    privateCloud: string;
    /** ID of the ExpressRoute circuit authorization. */
    expressRouteAuthorizationId: string | undefined;
    /**
     * Authorization key; pass it to a `Microsoft.Network/connections`
     * ExpressRoute connection.
     */
    expressRouteAuthorizationKey: Redacted.Redacted<string> | undefined;
    /** ID of the authorized ExpressRoute circuit. */
    expressRouteId: string | undefined;
    /** Provisioning state. */
    provisioningState: string | undefined;
  },
  never,
  Providers
> {}

/**
 * An authorization on an Azure VMware Solution private cloud's ExpressRoute
 * circuit (`Microsoft.AVS/privateClouds/authorizations`). Its key lets a
 * virtual network gateway connect to the private cloud.
 *
 * :::caution
 * Changing `privateCloud`, `name`, `expressRouteId`, or `resourceGroup`
 * replaces the authorization. The new authorization has a new key.
 * :::
 *
 * @see https://learn.microsoft.com/azure/azure-vmware/deploy-azure-vmware-solution#connect-to-azure-virtual-network-with-expressroute
 *
 * ### Connecting a Virtual Network
 * **Example:** Authorization key for an ExpressRoute gateway connection
 * ```typescript
 * const cloud = yield* Azure.VMware.PrivateCloud("cloud", {
 *   sku: "av36p",
 *   networkBlock: "10.175.0.0/22",
 *   clusterSize: 3,
 * });
 * const auth = yield* Azure.VMware.ExpressRouteAuthorization("gateway", {
 *   privateCloud: cloud.privateCloudName,
 * });
 * // auth.expressRouteAuthorizationKey and cloud.circuit.expressRouteId
 * // configure the Microsoft.Network/connections resource.
 * ```
 *
 * @resource
 */
export const ExpressRouteAuthorization = GroupedResource<ExpressRouteAuthorization>(
  "Azure.VMware.ExpressRouteAuthorization",
);

const createName = (id: string) => createAvsName(id, 64);

const getAuthorization = (
  subscriptionId: string,
  resourceGroupName: string,
  privateCloudName: string,
  authorizationName: string,
) =>
  orUndefinedIfNotFound(
    vmware.GetAuthorization({
      subscriptionId,
      resourceGroupName,
      privateCloudName,
      authorizationName,
    }),
  );

const toAttrs = (
  resourceGroup: string,
  privateCloud: string,
  name: string,
  authorization: vmware.GetAuthorizationResponse,
): ExpressRouteAuthorization["Attributes"] => ({
  authorizationName: name,
  authorizationResourceId: authorization.id ?? "",
  resourceGroup,
  privateCloud,
  expressRouteAuthorizationId: authorization.properties?.expressRouteAuthorizationId,
  // The API returns this secret as a plain string.
  expressRouteAuthorizationKey:
    authorization.properties?.expressRouteAuthorizationKey === undefined
      ? undefined
      : Redacted.make(authorization.properties?.expressRouteAuthorizationKey),
  expressRouteId: authorization.properties?.expressRouteId,
  provisioningState: authorization.properties?.provisioningState,
});

export const ExpressRouteAuthorizationProvider = () =>
  Provider.succeed(ExpressRouteAuthorization, {
    stables: [
      "authorizationName",
      "authorizationResourceId",
      "resourceGroup",
      "privateCloud",
      "expressRouteAuthorizationId",
      "expressRouteAuthorizationKey",
    ],

    // Authorizations live inside a private cloud; nuke removes them with it.
    list: Effect.fn(function* () {
      return [];
    }),

    diff: Effect.fn(function* ({ news, olds, output }) {
      if (output === undefined) return undefined;
      if (!isResolved(news)) return replaceOnMove(news, output, ["resourceGroup"]);
      if (
        parentChanged(news, output) ||
        (news.name !== undefined && news.name !== output.authorizationName) ||
        (olds !== undefined && !sameName(news.expressRouteId, olds.expressRouteId))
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
      const name = output?.authorizationName ?? olds?.name ?? (yield* createName(id));
      const observed = yield* getAuthorization(subscriptionId, resourceGroup, privateCloud, name);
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
      const name = news.name ?? output?.authorizationName ?? (yield* createName(id));
      const get = getAuthorization(subscriptionId, resourceGroup, privateCloud, name);

      // Observe; ensure. Nothing is mutable after creation.
      const observed = yield* get;
      if (observed === undefined) {
        yield* vmware.AuthorizationsCreateOrUpdate({
          subscriptionId,
          resourceGroupName: resourceGroup,
          privateCloudName: privateCloud,
          authorizationName: name,
          properties: news.expressRouteId ? { expressRouteId: news.expressRouteId } : {},
        });
      }
      const fresh = yield* waitForProvisioned(
        `AVS ExpressRoute authorization ${name}`,
        get,
        (authorization) => authorization.properties?.provisioningState,
        CHILD_BUDGET,
      );
      return toAttrs(resourceGroup, privateCloud, name, fresh);
    }),

    delete: Effect.fn(function* ({ output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ignoreNotFound(
        vmware.DeleteAuthorization({
          subscriptionId,
          resourceGroupName: output.resourceGroup,
          privateCloudName: output.privateCloud,
          authorizationName: output.authorizationName,
        }),
      );
      yield* waitUntilGone(
        `AVS ExpressRoute authorization ${output.authorizationName}`,
        getAuthorization(
          subscriptionId,
          output.resourceGroup,
          output.privateCloud,
          output.authorizationName,
        ),
        CHILD_BUDGET,
      );
    }),
  });
