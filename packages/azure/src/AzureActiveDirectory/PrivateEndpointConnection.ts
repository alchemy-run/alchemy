import * as aad from "@distilled.cloud/azure/azureactivedirectory";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import type { Resource } from "alchemy/Resource";
import { tagRecord } from "alchemy/Tags";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import {
  collectAll,
  ensureRegistered,
  ignoreNotFound,
  orUndefinedIfNotFound,
  stackAndStage,
  waitForProvisioned,
  waitUntilGone,
} from "../Arm.ts";
import { AzureEnvironment } from "../Environment.ts";
import { replaceOnMove } from "../internal/Diff.ts";
import type { Providers } from "../Providers.ts";
import { GroupedResource } from "../StackResourceGroup.ts";
import { getAadPrivateLinkPolicy } from "./PrivateLinkPolicy.ts";

export interface PrivateEndpointConnectionProps {
  /**
   * Resource group of the private link policy. Changing it replaces the
   * connection.
   */
  resourceGroup: string;
  /**
   * Name of the Microsoft Entra private link policy the private endpoint
   * connects to. Changing it replaces the connection.
   */
  policy: string;
  /**
   * ARM ID of the private endpoint whose connection request is managed.
   * Changing it replaces the connection.
   */
  privateEndpointId: string;
  /**
   * Decision on the connection request.
   * @default "Approved"
   */
  status?: "Approved" | "Rejected";
  /**
   * Reason for the decision, shown to the private endpoint's owner.
   * @default unmanaged
   */
  description?: string;
  /**
   * Actions the private endpoint's owner must take, if any.
   * @default unmanaged
   */
  actionsRequired?: string;
}

export interface PrivateEndpointConnection extends Resource<
  "Azure.AzureActiveDirectory.PrivateEndpointConnection",
  PrivateEndpointConnectionProps,
  {
    /** Name of the connection (assigned by Azure). */
    privateEndpointConnectionName: string;
    /** ARM resource ID of the connection. */
    privateEndpointConnectionId: string;
    /** Private link policy the endpoint connects to. */
    policy: string;
    /** Resource group of the private link policy. */
    resourceGroup: string;
    /** ARM ID of the private endpoint. */
    privateEndpointId: string;
    /** Observed status: `Pending`, `Approved`, `Rejected`, or `Disconnected`. */
    status: string | undefined;
    /** Observed reason for the decision. */
    description: string | undefined;
    /** Observed actions required of the endpoint's owner. */
    actionsRequired: string | undefined;
    /** Observed provisioning state of the connection. */
    provisioningState: string | undefined;
  },
  never,
  Providers
> {}

/**
 * Approval of a private endpoint's connection to a Private Link for
 * Microsoft Entra ID policy.
 * The ARM type is
 * `microsoft.aadiam/privateLinkForAzureAd/privateEndpointConnections`.
 *
 * Connections are not created directly: a private endpoint that targets the
 * policy (group `azuread`) with a *manual* connection leaves a `Pending`
 * request on it. This resource approves or rejects that request. Destroying
 * it removes the connection, which disconnects the private endpoint.
 *
 * :::caution
 * Changing `policy`, `privateEndpointId`, or `resourceGroup` replaces the
 * connection.
 * :::
 *
 * @see https://learn.microsoft.com/entra/identity/devices/howto-manage-private-link
 *
 * ### Approving Connections
 * **Example:** Approve a manual private endpoint request
 * ```typescript
 * const vnet = yield* Azure.Network.VirtualNetwork("vnet", {
 *   addressPrefixes: ["10.0.0.0/16"],
 * });
 * const subnet = yield* Azure.Network.Subnet("app", {
 *   virtualNetwork: vnet.virtualNetworkName,
 *   addressPrefix: "10.0.1.0/24",
 * });
 * const policy = yield* Azure.AzureActiveDirectory.PrivateLinkPolicy("entra");
 * const endpoint = yield* Azure.Network.PrivateEndpoint("entra", {
 *   subnetId: subnet.subnetId,
 *   manualPrivateLinkServiceConnections: [
 *     { privateLinkServiceId: policy.policyId, groupIds: ["azuread"] },
 *   ],
 * });
 * yield* Azure.AzureActiveDirectory.PrivateEndpointConnection("entra-approval", {
 *   policy: policy.policyName,
 *   privateEndpointId: endpoint.privateEndpointId,
 *   description: "Approved for the corporate VNet",
 * });
 * ```
 *
 * **Example:** Reject a request
 * ```typescript
 * const policy = yield* Azure.AzureActiveDirectory.PrivateLinkPolicy("entra");
 * const vnet = yield* Azure.Network.VirtualNetwork("vnet", {
 *   addressPrefixes: ["10.0.0.0/16"],
 * });
 * const subnet = yield* Azure.Network.Subnet("app", {
 *   virtualNetwork: vnet.virtualNetworkName,
 *   addressPrefix: "10.0.1.0/24",
 * });
 * const endpoint = yield* Azure.Network.PrivateEndpoint("entra", {
 *   subnetId: subnet.subnetId,
 *   manualPrivateLinkServiceConnections: [
 *     { privateLinkServiceId: policy.policyId, groupIds: ["azuread"] },
 *   ],
 * });
 * yield* Azure.AzureActiveDirectory.PrivateEndpointConnection("entra-approval", {
 *   policy: policy.policyName,
 *   privateEndpointId: endpoint.privateEndpointId,
 *   status: "Rejected",
 *   description: "Use the hub endpoint instead",
 * });
 * ```
 *
 * @resource
 */
export const PrivateEndpointConnection = GroupedResource<PrivateEndpointConnection>(
  "Azure.AzureActiveDirectory.PrivateEndpointConnection",
);

export class AadPrivateEndpointConnectionRequestMissing extends Data.TaggedError(
  "Azure.AzureActiveDirectory.PrivateEndpointConnectionRequestMissing",
)<{ readonly message: string }> {}

type Observed = aad.PrivateEndpointConnection;

const sameId = (a: string | undefined, b: string) => (a ?? "").toLowerCase() === b.toLowerCase();

const getConnection = (
  subscriptionId: string,
  resourceGroupName: string,
  policyName: string,
  privateEndpointConnectionName: string,
) =>
  orUndefinedIfNotFound(
    aad.GetPrivateEndpointConnection({
      subscriptionId,
      resourceGroupName,
      policyName,
      privateEndpointConnectionName,
    }),
  ).pipe(
    // No policy, hence no connection, can exist where the subscription does
    // not expose `privateLinkForAzureAd`.
    Effect.catchTag("InvalidResourceType", () => Effect.succeed(undefined)),
  );

/** The policy's connection for the given private endpoint. */
const findConnection = Effect.fn(function* (
  subscriptionId: string,
  resourceGroupName: string,
  policyName: string,
  privateEndpointId: string,
) {
  const page = yield* orUndefinedIfNotFound(
    collectAll(aad.ListPrivateEndpointConnectionByPolicyName, {
      subscriptionId,
      resourceGroupName,
      policyName,
    }),
  ).pipe(Effect.catchTag("InvalidResourceType", () => Effect.succeed(undefined)));
  return (page?.value ?? []).find((connection) =>
    sameId(connection.properties?.privateEndpoint?.id, privateEndpointId),
  );
});

/** Whether the parent policy is tagged as owned by this stack and stage. */
const isPolicyOwnedByStack = Effect.fn(function* (
  subscriptionId: string,
  resourceGroupName: string,
  policyName: string,
) {
  const policy = yield* getAadPrivateLinkPolicy(subscriptionId, resourceGroupName, policyName);
  if (policy === undefined) return false;
  const { stack, stage } = yield* stackAndStage;
  const tags = tagRecord(policy.tags);
  return tags["alchemy::stack"] === stack && tags["alchemy::stage"] === stage;
});

const toAttrs = (
  resourceGroup: string,
  policy: string,
  privateEndpointId: string,
  connection: Observed,
): PrivateEndpointConnection["Attributes"] => {
  const state = connection.properties?.privateLinkServiceConnectionState;
  return {
    privateEndpointConnectionName: connection.name ?? "",
    privateEndpointConnectionId: connection.id ?? "",
    policy,
    resourceGroup,
    privateEndpointId,
    status: state?.status,
    description: state?.description,
    actionsRequired: state?.actionsRequired,
    provisioningState: connection.properties?.provisioningState,
  };
};

export const PrivateEndpointConnectionProvider = () =>
  Provider.succeed(PrivateEndpointConnection, {
    stables: [
      "privateEndpointConnectionName",
      "privateEndpointConnectionId",
      "policy",
      "resourceGroup",
      "privateEndpointId",
    ],

    // Connections disappear with their policy or endpoint.
    list: Effect.fn(function* () {
      return [];
    }),

    diff: Effect.fn(function* ({ news, output }) {
      if (output === undefined) return undefined;
      if (!isResolved(news)) return replaceOnMove(news, output, ["resourceGroup"]);
      if (
        news.resourceGroup.toLowerCase() !== output.resourceGroup.toLowerCase() ||
        news.policy.toLowerCase() !== output.policy.toLowerCase() ||
        !sameId(news.privateEndpointId, output.privateEndpointId)
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const resourceGroup = output?.resourceGroup ?? olds?.resourceGroup;
      const policy = output?.policy ?? olds?.policy;
      const privateEndpointId = output?.privateEndpointId ?? olds?.privateEndpointId;
      if (resourceGroup === undefined || policy === undefined || privateEndpointId === undefined) {
        return undefined;
      }
      const observed = yield* findConnection(
        subscriptionId,
        resourceGroup,
        policy,
        privateEndpointId,
      );
      if (observed === undefined) return undefined;
      const attrs = toAttrs(resourceGroup, policy, privateEndpointId, observed);
      return (yield* isPolicyOwnedByStack(subscriptionId, resourceGroup, policy))
        ? attrs
        : Unowned(attrs);
    }),

    reconcile: Effect.fn(function* ({ news }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ensureRegistered(subscriptionId, "microsoft.aadiam");
      const { resourceGroup, policy, privateEndpointId } = news;
      const status = news.status ?? "Approved";

      // Observe. The request appears on the policy shortly after the
      // private endpoint is created; it cannot be created from this side.
      const observed = yield* findConnection(
        subscriptionId,
        resourceGroup,
        policy,
        privateEndpointId,
      ).pipe(
        Effect.flatMap((found) =>
          found === undefined
            ? Effect.fail(
                new AadPrivateEndpointConnectionRequestMissing({
                  message: `no connection from private endpoint ${privateEndpointId} on Entra private link policy ${policy}`,
                }),
              )
            : Effect.succeed(found),
        ),
        Effect.retry({
          while: (e) =>
            e._tag === "Azure.AzureActiveDirectory.PrivateEndpointConnectionRequestMissing",
          schedule: Schedule.spaced("5 seconds"),
          times: 12,
        }),
      );
      const name = observed.name ?? "";
      const get = getConnection(subscriptionId, resourceGroup, policy, name);

      // Sync the decision against the observed state; send only on a delta.
      const state = observed.properties?.privateLinkServiceConnectionState;
      const description = news.description ?? state?.description;
      const actionsRequired = news.actionsRequired ?? state?.actionsRequired;
      if (
        state?.status !== status ||
        state?.description !== description ||
        state?.actionsRequired !== actionsRequired
      ) {
        yield* aad.CreatePrivateEndpointConnection({
          subscriptionId,
          resourceGroupName: resourceGroup,
          policyName: policy,
          privateEndpointConnectionName: name,
          properties: {
            privateEndpoint: observed.properties?.privateEndpoint,
            privateLinkServiceConnectionState: {
              status,
              description,
              actionsRequired,
            },
          },
        });
      }
      const fresh = yield* waitForProvisioned(
        `Entra private endpoint connection ${name}`,
        get,
        (connection) =>
          connection.properties?.privateLinkServiceConnectionState?.status === status
            ? connection.properties.provisioningState
            : "Updating",
        { interval: "3 seconds", times: 40 },
      );
      return toAttrs(resourceGroup, policy, privateEndpointId, fresh);
    }),

    delete: Effect.fn(function* ({ output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ignoreNotFound(
        aad.DeletePrivateEndpointConnection({
          subscriptionId,
          resourceGroupName: output.resourceGroup,
          policyName: output.policy,
          privateEndpointConnectionName: output.privateEndpointConnectionName,
        }),
      ).pipe(Effect.catchTag("InvalidResourceType", () => Effect.void));
      yield* waitUntilGone(
        `Entra private endpoint connection ${output.privateEndpointConnectionName}`,
        getConnection(
          subscriptionId,
          output.resourceGroup,
          output.policy,
          output.privateEndpointConnectionName,
        ),
      );
    }),

    nuke: {
      dependsOn: ["Azure.AzureActiveDirectory.PrivateLinkPolicy", "Azure.Resources.ResourceGroup"],
    },
  });
