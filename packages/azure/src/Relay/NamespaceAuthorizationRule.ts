import * as relay from "@distilled.cloud/azure/relay";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import type { Resource } from "alchemy/Resource";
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
  type AccessRight,
  createEntityName,
  normalizeRights,
  rightsEqual,
  sameName,
  toSecrets,
} from "./internal.ts";

export type { AccessRight as RelayAccessRight };

/** Built-in namespace rule Azure creates; Alchemy never deletes it. */
const ROOT_MANAGE_RULE = "RootManageSharedAccessKey";

export interface NamespaceAuthorizationRuleProps {
  /**
   * Resource group of the namespace.
   *
   * :::caution
   * Changing it replaces the rule.
   * :::
   * @default the stack's resource group (`<stack>-<stage>`)
   */
  resourceGroup: string;
  /**
   * Relay namespace the rule grants access to.
   *
   * :::caution
   * Changing it replaces the rule.
   * :::
   */
  namespace: string;
  /**
   * Rule name: 1-50 letters, digits, `.`, `-`, and `_`.
   *
   * :::caution
   * Changing it replaces the rule.
   * :::
   * @default a unique name generated from the app, stage, and logical ID
   */
  name?: string;
  /**
   * Granted rights. `Manage` implies `Listen` and `Send`; Alchemy adds them
   * automatically.
   */
  rights: AccessRight[];
}

export interface NamespaceAuthorizationRule extends Resource<
  "Azure.Relay.NamespaceAuthorizationRule",
  NamespaceAuthorizationRuleProps,
  {
    /** Name of the rule. */
    authorizationRuleName: string;
    /** ARM resource ID of the rule. */
    authorizationRuleId: string;
    /** Namespace the rule grants access to. */
    namespaceName: string;
    /** Resource group of the namespace. */
    resourceGroup: string;
    /** Granted rights (sorted; `Manage` implies `Listen` and `Send`). */
    rights: AccessRight[];
    /** Primary SAS key. */
    primaryKey: Redacted.Redacted<string> | undefined;
    /** Secondary SAS key. */
    secondaryKey: Redacted.Redacted<string> | undefined;
    /** Primary connection string (`Endpoint=sb://...;SharedAccessKeyName=...`). */
    primaryConnectionString: Redacted.Redacted<string> | undefined;
    /** Secondary connection string. */
    secondaryConnectionString: Redacted.Redacted<string> | undefined;
  },
  never,
  Providers
> {}

/**
 * A shared access (SAS) authorization rule on an Azure Relay namespace
 * (`Microsoft.Relay/namespaces/authorizationRules`). It
 * grants `Listen`, `Send`, and/or `Manage` on every hybrid connection and
 * WCF relay in the namespace and exposes the rule's keys and connection
 * strings as secrets.
 *
 * Authorization rules have no tags or metadata: Alchemy treats a rule it
 * did not create (e.g. an existing rule with the same explicit `name`) as
 * unowned and only takes it over with `--adopt`. The built-in
 * `RootManageSharedAccessKey` rule is never deleted.
 *
 * @see https://learn.microsoft.com/azure/azure-relay/relay-authentication-and-authorization
 *
 * ### Creating a Rule
 * **Example:** Listen-only rule for on-premises listeners
 * ```typescript
 * const ns = yield* Azure.Relay.Namespace("relay");
 * const listener = yield* Azure.Relay.NamespaceAuthorizationRule("listener", {
 *   namespace: ns.namespaceName,
 *   rights: ["Listen"],
 * });
 * // listener.primaryConnectionString is a Redacted secret
 * ```
 *
 * **Example:** Listen and send
 * ```typescript
 * const ns = yield* Azure.Relay.Namespace("relay");
 * const app = yield* Azure.Relay.NamespaceAuthorizationRule("app", {
 *   namespace: ns.namespaceName,
 *   rights: ["Listen", "Send"],
 * });
 * ```
 *
 * @resource
 */
export const NamespaceAuthorizationRule = GroupedResource<NamespaceAuthorizationRule>(
  "Azure.Relay.NamespaceAuthorizationRule",
);

interface Where {
  subscriptionId: string;
  resourceGroupName: string;
  namespaceName: string;
  authorizationRuleName: string;
}

const getRule = (where: Where) => orUndefinedIfNotFound(relay.GetNamespaceAuthorizationRule(where));

const toAttrs = Effect.fn(function* (
  where: Where,
  rule: relay.GetNamespaceAuthorizationRuleResponse,
) {
  const keys = yield* orUndefinedIfNotFound(relay.ListNamespaceKeys(where));
  return {
    authorizationRuleName: where.authorizationRuleName,
    authorizationRuleId: rule.id ?? "",
    namespaceName: where.namespaceName,
    resourceGroup: where.resourceGroupName,
    rights: normalizeRights(rule.properties?.rights ?? []),
    ...toSecrets(keys ?? {}),
  } satisfies NamespaceAuthorizationRule["Attributes"];
});

export const NamespaceAuthorizationRuleProvider = () =>
  Provider.succeed(NamespaceAuthorizationRule, {
    stables: ["authorizationRuleName", "authorizationRuleId", "namespaceName", "resourceGroup"],

    // Rules live inside a namespace; nuke removes them with it.
    list: Effect.fn(function* () {
      return [];
    }),

    diff: Effect.fn(function* ({ news, output }) {
      if (output === undefined) return undefined;
      if (!isResolved(news)) return replaceOnMove(news, output, ["resourceGroup"]);
      if (
        !sameName(news.resourceGroup, output.resourceGroup) ||
        !sameName(news.namespace, output.namespaceName) ||
        (news.name !== undefined && !sameName(news.name, output.authorizationRuleName))
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const resourceGroupName = output?.resourceGroup ?? olds?.resourceGroup;
      const namespaceName = output?.namespaceName ?? olds?.namespace;
      if (resourceGroupName === undefined || namespaceName === undefined) {
        return undefined;
      }
      const where = {
        subscriptionId,
        resourceGroupName,
        namespaceName,
        authorizationRuleName:
          output?.authorizationRuleName ?? olds?.name ?? (yield* createEntityName(id, 50)),
      };
      const observed = yield* getRule(where);
      if (observed === undefined) return undefined;
      const attrs = yield* toAttrs(where, observed);
      // No tags or metadata: only a rule we already track is provably ours.
      return output !== undefined ? attrs : Unowned(attrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ensureRegistered(subscriptionId, "Microsoft.Relay");
      const where = {
        subscriptionId,
        resourceGroupName: news.resourceGroup,
        namespaceName: news.namespace,
        authorizationRuleName:
          news.name ?? output?.authorizationRuleName ?? (yield* createEntityName(id, 50)),
      };
      const rights = normalizeRights(news.rights);

      // Observe.
      const observed = yield* getRule(where);

      // Ensure + sync rights.
      if (observed === undefined || !rightsEqual(observed.properties?.rights, rights)) {
        yield* relay.NamespacesCreateOrUpdateAuthorizationRule({
          ...where,
          properties: { rights },
        });
      }

      const fresh = yield* waitForProvisioned(
        `relay namespace rule ${where.authorizationRuleName}`,
        getRule(where),
        () => undefined,
        { interval: "2 seconds", times: 15 },
      );
      return yield* toAttrs(where, fresh);
    }),

    delete: Effect.fn(function* ({ output }) {
      if (sameName(output.authorizationRuleName, ROOT_MANAGE_RULE)) return;
      const { subscriptionId } = yield* AzureEnvironment.current;
      const where = {
        subscriptionId,
        resourceGroupName: output.resourceGroup,
        namespaceName: output.namespaceName,
        authorizationRuleName: output.authorizationRuleName,
      };
      yield* ignoreNotFound(relay.DeleteNamespaceAuthorizationRule(where));
      yield* waitUntilGone(`relay namespace rule ${output.authorizationRuleName}`, getRule(where));
    }),

    nuke: { dependsOn: ["Azure.Relay.Namespace"] },
  });
