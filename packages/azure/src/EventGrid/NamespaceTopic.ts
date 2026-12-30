import * as eventgrid from "@distilled.cloud/azure/eventgrid";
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
import { createEventGridName, namespaceTopicsHostname, redactKeys, sameName } from "./common.ts";

export interface NamespaceTopicProps {
  /**
   * Resource group of the namespace.
   *
   * :::caution
   * Changing it replaces the topic.
   * :::
   * @default the stack's resource group (`Azure.resourceGroup(...)`, else `<stack>-<stage>`)
   */
  resourceGroup: string;
  /**
   * Name of the parent Event Grid namespace, e.g. `namespace.namespaceName`
   * of an `Azure.EventGrid.Namespace`.
   *
   * :::caution
   * Changing it replaces the topic.
   * :::
   */
  namespace: string;
  /**
   * Topic name: 3-50 letters, digits, and hyphens. If omitted, a unique
   * name is generated from the app, stage, and logical ID.
   *
   * :::caution
   * Changing it replaces the topic.
   * :::
   * @default a name generated from the app, stage, and logical ID
   */
  name?: string;
  /**
   * Days events are retained for pull delivery (1-7). Updated in place.
   * @default Azure's default (`7`)
   */
  eventRetentionInDays?: number;
}

export interface NamespaceTopic extends Resource<
  "Azure.EventGrid.NamespaceTopic",
  NamespaceTopicProps,
  {
    /** Name of the topic. */
    namespaceTopicName: string;
    /** ARM resource ID of the topic. */
    namespaceTopicId: string;
    /** Name of the parent namespace. */
    namespace: string;
    /** Resource group of the parent namespace. */
    resourceGroup: string;
    /**
     * Data-plane hostname of the namespace's topics, e.g.
     * `ns.eastus-1.eventgrid.azure.net`; publishers send to it.
     */
    topicsHostname: string;
    /** Days events are retained. */
    eventRetentionInDays: number | undefined;
    /** Primary SAS key of the topic. */
    primaryKey: Redacted.Redacted<string> | undefined;
    /** Secondary SAS key of the topic. */
    secondaryKey: Redacted.Redacted<string> | undefined;
  },
  never,
  Providers
> {}

/**
 * A topic in an Event Grid namespace (`Microsoft.EventGrid/namespaces/topics`).
 * It accepts CloudEvents (v1.0) from your publishers and delivers them to
 * `Azure.EventGrid.NamespaceTopicEventSubscription`s by pull (queue) or
 * push.
 *
 * Namespace topics have no tags; ownership follows the parent namespace.
 *
 * :::caution[Changing `name`, `namespace`, or `resourceGroup` replaces the topic]
 * Alchemy creates a new topic and deletes the old one with its event
 * subscriptions and retained events.
 * :::
 *
 * @see https://learn.microsoft.com/azure/event-grid/concepts-event-grid-namespaces
 *
 * ### Creating a Namespace Topic
 * **Example:** Topic that retains events for one day
 * ```typescript
 * const namespace = yield* Azure.EventGrid.Namespace("events");
 * const orders = yield* Azure.EventGrid.NamespaceTopic("orders", {
 *   namespace: namespace.namespaceName,
 *   eventRetentionInDays: 1,
 * });
 * ```
 *
 * @resource
 */
export const NamespaceTopic = GroupedResource<NamespaceTopic>("Azure.EventGrid.NamespaceTopic");

const getNamespaceTopic = (
  subscriptionId: string,
  resourceGroupName: string,
  namespaceName: string,
  topicName: string,
) =>
  orUndefinedIfNotFound(
    eventgrid.GetNamespaceTopic({
      subscriptionId,
      resourceGroupName,
      namespaceName,
      topicName,
    }),
  );

const listKeys = (
  subscriptionId: string,
  resourceGroupName: string,
  namespaceName: string,
  topicName: string,
) =>
  orUndefinedIfNotFound(
    eventgrid.ListNamespaceTopicSharedAccessKeys({
      subscriptionId,
      resourceGroupName,
      namespaceName,
      topicName,
    }),
  );

const toAttrs = (
  resourceGroup: string,
  namespace: string,
  name: string,
  topic: Pick<eventgrid.NamespaceTopic, "id" | "properties">,
  keys: { key1?: Redacted.Redacted<string>; key2?: Redacted.Redacted<string> } | undefined,
  topicsHostname: string,
): NamespaceTopic["Attributes"] => ({
  namespaceTopicName: name,
  namespaceTopicId: topic.id ?? "",
  namespace,
  resourceGroup,
  topicsHostname,
  eventRetentionInDays: topic.properties?.eventRetentionInDays,
  ...redactKeys(keys),
});

export const NamespaceTopicProvider = () =>
  Provider.succeed(NamespaceTopic, {
    stables: ["namespaceTopicName", "namespaceTopicId", "namespace", "resourceGroup"],

    // Namespace topics are deleted with their namespace.
    list: Effect.fn(function* () {
      return [];
    }),

    diff: Effect.fn(function* ({ news, output }) {
      if (output === undefined) return undefined;
      if (!isResolved(news)) return replaceOnMove(news, output, ["resourceGroup"]);
      if (
        !sameName(news.resourceGroup, output.resourceGroup) ||
        !sameName(news.namespace, output.namespace) ||
        (news.name !== undefined && news.name !== output.namespaceTopicName)
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    // Namespace topics carry no tags; ownership follows the parent namespace.
    read: Effect.fn(function* ({ id, olds, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const resourceGroup = output?.resourceGroup ?? olds?.resourceGroup;
      const namespace = output?.namespace ?? olds?.namespace;
      if (resourceGroup === undefined || namespace === undefined) {
        return undefined;
      }
      const name = output?.namespaceTopicName ?? olds?.name ?? (yield* createEventGridName(id, 50));
      const observed = yield* getNamespaceTopic(subscriptionId, resourceGroup, namespace, name);
      if (observed === undefined) return undefined;
      const keys = yield* listKeys(subscriptionId, resourceGroup, namespace, name);
      const hostname = yield* namespaceTopicsHostname(subscriptionId, resourceGroup, namespace);
      return toAttrs(resourceGroup, namespace, name, observed, keys, hostname);
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ensureRegistered(subscriptionId, "Microsoft.EventGrid");
      const { resourceGroup, namespace } = news;
      const name = news.name ?? output?.namespaceTopicName ?? (yield* createEventGridName(id, 50));
      const where = {
        subscriptionId,
        resourceGroupName: resourceGroup,
        namespaceName: namespace,
        topicName: name,
      };
      const get = getNamespaceTopic(subscriptionId, resourceGroup, namespace, name);
      const label = `event grid namespace topic ${name}`;
      const stateOf = (topic: Pick<eventgrid.NamespaceTopic, "properties">) =>
        topic.properties?.provisioningState;

      // Observe.
      let observed = yield* get;

      // Ensure.
      if (observed === undefined) {
        yield* eventgrid.NamespaceTopicsCreateOrUpdate({
          ...where,
          properties: {
            publisherType: "Custom",
            inputSchema: "CloudEventSchemaV1_0",
            eventRetentionInDays: news.eventRetentionInDays,
          },
        });
      }
      observed = yield* waitForProvisioned(label, get, stateOf, { times: 60 });

      // Sync retention against observed state.
      if (
        news.eventRetentionInDays !== undefined &&
        observed.properties?.eventRetentionInDays !== news.eventRetentionInDays
      ) {
        yield* eventgrid.UpdateNamespaceTopic({
          ...where,
          properties: { eventRetentionInDays: news.eventRetentionInDays },
        });
        observed = yield* waitForProvisioned(label, get, stateOf, {
          times: 60,
        });
      }

      const keys = yield* listKeys(subscriptionId, resourceGroup, namespace, name);
      const hostname = yield* namespaceTopicsHostname(subscriptionId, resourceGroup, namespace);
      return toAttrs(resourceGroup, namespace, name, observed, keys, hostname);
    }),

    delete: Effect.fn(function* ({ output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ignoreNotFound(
        eventgrid.DeleteNamespaceTopic({
          subscriptionId,
          resourceGroupName: output.resourceGroup,
          namespaceName: output.namespace,
          topicName: output.namespaceTopicName,
        }),
      );
      yield* waitUntilGone(
        `event grid namespace topic ${output.namespaceTopicName}`,
        getNamespaceTopic(
          subscriptionId,
          output.resourceGroup,
          output.namespace,
          output.namespaceTopicName,
        ),
        { times: 60 },
      );
    }),

    nuke: { dependsOn: ["Azure.EventGrid.Namespace"] },
  });
