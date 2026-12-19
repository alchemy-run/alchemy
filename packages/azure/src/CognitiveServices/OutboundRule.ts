import * as cognitiveservices from "@distilled.cloud/azure/cognitiveservices";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import type { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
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
import { isAccountOwnedByStack } from "./Account.ts";
import { createChildName, sameArm, sameValue, whileAccountBusy } from "./Common.ts";
import { MANAGED_NETWORK_BUDGET, MANAGED_NETWORK_NAME } from "./ManagedNetwork.ts";

export interface PrivateEndpointDestination {
  /** ARM ID of the resource to reach through a private endpoint. */
  serviceResourceId: string;
  /** Private-link sub-resource, e.g. `blob`, `vault`, `searchService`. */
  subresourceTarget: string;
}

export interface ServiceTagDestination {
  /** Service tag, e.g. `AzureActiveDirectory`. */
  serviceTag: string;
  /** Protocol: `TCP`, `UDP`, `ICMP`, or `*`. */
  protocol: string;
  /** Port ranges, e.g. `"443"` or `"80,443"`. */
  portRanges: string;
  /** Rule action. */
  action?: "Allow" | "Deny";
}

export interface OutboundRuleProps {
  /** Resource group of the account. Changing it replaces the rule. */
  resourceGroup: string;
  /** Account whose managed network holds the rule. Changing it replaces the rule. */
  account: string;
  /**
   * Rule name. If omitted, a unique name is generated from the app, stage,
   * and logical ID. Changing it replaces the rule.
   */
  name?: string;
  /**
   * Rule type: `PrivateEndpoint` (reach an Azure resource privately),
   * `FQDN` (only with `AllowOnlyApprovedOutbound`, which deploys an Azure
   * Firewall), or `ServiceTag`.
   */
  type: "FQDN" | "PrivateEndpoint" | "ServiceTag";
  /**
   * Destination matching `type`: a domain name for `FQDN`, a
   * {@link PrivateEndpointDestination} for `PrivateEndpoint`, or a
   * {@link ServiceTagDestination} for `ServiceTag`.
   */
  destination: string | PrivateEndpointDestination | ServiceTagDestination;
  /**
   * Rule category.
   * @default "UserDefined"
   */
  category?: "UserDefined" | "Required" | "Recommended" | "Dependency";
}

export interface OutboundRule extends Resource<
  "Azure.CognitiveServices.OutboundRule",
  OutboundRuleProps,
  {
    /** Name of the rule. */
    ruleName: string;
    /** ARM resource ID of the rule. */
    outboundRuleId: string;
    /** Account whose managed network holds the rule. */
    account: string;
    /** Resource group of the account. */
    resourceGroup: string;
    /** Rule type. */
    type: string;
    /** Rule status (`Active`, `Inactive`, ...). */
    status: string | undefined;
  },
  never,
  Providers
> {}

/**
 * An outbound rule of an Azure AI Foundry managed network
 * (`Microsoft.CognitiveServices/accounts/managedNetworks/default/outboundRules`,
 * preview): a private endpoint to an Azure resource, an allowed FQDN, or an
 * allowed service tag.
 *
 * With `isolationMode: "AllowInternetOutbound"` only `PrivateEndpoint`
 * rules are accepted; FQDN rules need `AllowOnlyApprovedOutbound`, which
 * deploys a billed Azure Firewall.
 *
 * A `PrivateEndpoint` rule is approved by the account's managed identity,
 * which needs the "Azure AI Enterprise Network Connection Approver" role
 * (`b556d68e-0be0-4f35-a333-ad7ee1ce17ea`) on the target resource.
 *
 * @see https://learn.microsoft.com/azure/ai-foundry/how-to/managed-network
 *
 * ### Private Endpoints
 * **Example:** Reach a storage account privately
 * ```typescript
 * yield* Azure.Authorization.RoleAssignment("approver", {
 *   scope: storage.storageAccountId,
 *   roleDefinitionId: "b556d68e-0be0-4f35-a333-ad7ee1ce17ea",
 *   principalId: account.principalId,
 *   principalType: "ServicePrincipal",
 * });
 * yield* Azure.CognitiveServices.OutboundRule("storage", {
 *   account: network.account,
 *   type: "PrivateEndpoint",
 *   destination: {
 *     serviceResourceId: storage.storageAccountId,
 *     subresourceTarget: "blob",
 *   },
 * });
 * ```
 *
 * ### Approved FQDNs
 * **Example:** Allow PyPI
 * ```typescript
 * yield* Azure.CognitiveServices.OutboundRule("pypi", {
 *   account: network.account,
 *   type: "FQDN",
 *   destination: "pypi.org",
 * });
 * ```
 *
 * @resource
 */
export const OutboundRule = GroupedResource<OutboundRule>("Azure.CognitiveServices.OutboundRule");

const getRule = (
  subscriptionId: string,
  resourceGroupName: string,
  accountName: string,
  ruleName: string,
) =>
  orUndefinedIfNotFound(
    cognitiveservices.GetOutboundRule({
      subscriptionId,
      resourceGroupName,
      accountName,
      managedNetworkName: MANAGED_NETWORK_NAME,
      ruleName,
    }),
  );

const toAttrs = (
  resourceGroup: string,
  account: string,
  name: string,
  rule: cognitiveservices.GetOutboundRuleResponse,
): OutboundRule["Attributes"] => ({
  ruleName: name,
  outboundRuleId: rule.id ?? "",
  account,
  resourceGroup,
  type: rule.properties.type,
  status: rule.properties.status,
});

/** Rule `status` as a provisioning state: `Active`/`Inactive` are settled. */
const ruleState = (rule: cognitiveservices.GetOutboundRuleResponse) => {
  const status = rule.properties.status;
  return status === "Active" || status === "Inactive" ? "Succeeded" : status;
};

const normalize = (destination: unknown) =>
  typeof destination === "string"
    ? destination.toLowerCase()
    : Object.fromEntries(
        Object.entries((destination ?? {}) as Record<string, unknown>).map(([k, v]) => [
          k,
          typeof v === "string" ? v.toLowerCase() : v,
        ]),
      );

const destinationMatches = (observed: unknown, desired: unknown) => {
  if (typeof desired === "string") return normalize(observed) === normalize(desired);
  const have = normalize(observed) as Record<string, unknown>;
  return Object.entries(normalize(desired) as Record<string, unknown>).every(([k, v]) =>
    sameValue(have[k], v),
  );
};

export const OutboundRuleProvider = () =>
  Provider.succeed(OutboundRule, {
    stables: ["ruleName", "outboundRuleId", "account", "resourceGroup"],

    // Rules live inside a managed network; nuke removes them with it.
    list: Effect.fn(function* () {
      return [];
    }),

    diff: Effect.fn(function* ({ news, olds, output }) {
      if (output === undefined) return undefined;
      if (!isResolved(news)) return replaceOnMove(news, output, ["resourceGroup"]);
      if (
        !sameArm(news.resourceGroup, output.resourceGroup) ||
        !sameArm(news.account, output.account)
      ) {
        return { action: "replace" } as const;
      }
      // A network holds one rule per destination ("There is already an
      // outbound rule to the same destination"), so a renamed rule must
      // release it first.
      if (news.name !== undefined && !sameArm(news.name, output.ruleName)) {
        return { action: "replace", deleteFirst: true } as const;
      }
      // Azure rejects any change to an existing user-defined rule ("Outbound
      // rules are immutable after creation"); the name stays, so the old
      // rule must go first.
      if (
        olds !== undefined &&
        (olds.type !== news.type ||
          (olds.category ?? "UserDefined") !== (news.category ?? "UserDefined") ||
          !destinationMatches(olds.destination, news.destination))
      ) {
        return { action: "replace", deleteFirst: true } as const;
      }
      return undefined;
    }),

    // Rules carry no tags; ownership follows the account.
    read: Effect.fn(function* ({ id, olds, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const resourceGroup = output?.resourceGroup ?? olds?.resourceGroup;
      const account = output?.account ?? olds?.account;
      if (resourceGroup === undefined || account === undefined) {
        return undefined;
      }
      const name = output?.ruleName ?? olds?.name ?? (yield* createChildName(id));
      const observed = yield* getRule(subscriptionId, resourceGroup, account, name);
      if (observed === undefined) return undefined;
      const attrs = toAttrs(resourceGroup, account, name, observed);
      return (yield* isAccountOwnedByStack(subscriptionId, resourceGroup, account))
        ? attrs
        : Unowned(attrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ensureRegistered(subscriptionId, "Microsoft.CognitiveServices");
      const { resourceGroup, account } = news;
      const name = news.name ?? output?.ruleName ?? (yield* createChildName(id));
      const category = news.category ?? "UserDefined";
      const get = getRule(subscriptionId, resourceGroup, account, name);

      // Observe; the PUT (LRO) upserts the rule when missing or different.
      const observed = yield* get;
      if (
        observed === undefined ||
        observed.properties.type !== news.type ||
        observed.properties.category !== category ||
        !destinationMatches(observed.properties.destination, news.destination)
      ) {
        yield* cognitiveservices
          .OutboundRuleCreateOrUpdate({
            subscriptionId,
            resourceGroupName: resourceGroup,
            accountName: account,
            managedNetworkName: MANAGED_NETWORK_NAME,
            ruleName: name,
            // `type` and `destination` are separate props, so TypeScript
            // cannot pick the union arm (`destination` follows `type`).
            properties: {
              type: news.type,
              category,
              destination: news.destination,
            } as cognitiveservices.OutboundRuleInput,
          })
          .pipe(
            Effect.retry(whileAccountBusy),
            // A just-granted approver role takes minutes to propagate to the
            // account's managed identity.
            Effect.retry({
              while: (e) => e._tag === "CognitiveServicesPrivateEndpointApprovalForbidden",
              schedule: Schedule.spaced("15 seconds"),
              times: 20,
            }),
          );
      }
      const fresh = yield* waitForProvisioned(
        `outbound rule ${name}`,
        get,
        ruleState,
        MANAGED_NETWORK_BUDGET,
      );
      return toAttrs(resourceGroup, account, name, fresh);
    }),

    delete: Effect.fn(function* ({ output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const get = getRule(subscriptionId, output.resourceGroup, output.account, output.ruleName);
      // A rule still provisioning its private endpoint rejects the delete
      // as "in conflicting state"; let it settle first.
      yield* waitForProvisioned(
        `outbound rule ${output.ruleName}`,
        get,
        ruleState,
        MANAGED_NETWORK_BUDGET,
      ).pipe(Effect.ignore);
      yield* ignoreNotFound(
        cognitiveservices
          .DeleteOutboundRule({
            subscriptionId,
            resourceGroupName: output.resourceGroup,
            accountName: output.account,
            managedNetworkName: MANAGED_NETWORK_NAME,
            ruleName: output.ruleName,
          })
          .pipe(
            Effect.retry(whileAccountBusy),
            Effect.retry({
              while: (e) => e._tag === "CognitiveServicesOutboundRuleConflictingState",
              schedule: Schedule.spaced("10 seconds"),
              times: 30,
            }),
          ),
      );
      yield* waitUntilGone(
        `outbound rule ${output.ruleName}`,
        getRule(subscriptionId, output.resourceGroup, output.account, output.ruleName),
        MANAGED_NETWORK_BUDGET,
      );
    }),
  });
