import * as appsync from "@distilled.cloud/aws/appsync";
import { deepEqual, isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import type { Providers } from "../Providers.ts";
import { retryConcurrentModification, syncAppSyncTags, tagRecord } from "./common.ts";
import type { EventApi } from "./EventApi.ts";
import type { AuthenticationType } from "./GraphqlApi.ts";

export interface ChannelNamespaceProps {
  /**
   * ID of the Event API. Usually derived from `api.apiId` by the
   * {@link ChannelNamespace} wrapper.
   */
  apiId: string;
  /**
   * Name of the namespace: the first segment of every channel path in it
   * (`/{name}/...`). Letters, digits and hyphens, up to 50 characters. If
   * omitted, a deterministic physical name is generated. Changing it
   * triggers a replacement.
   */
  name?: string;
  /**
   * The modes allowed to publish to channels in this namespace.
   * @default the API's `defaultPublishAuthModes`
   */
  publishAuthModes?: AuthenticationType[];
  /**
   * The modes allowed to subscribe to channels in this namespace.
   * @default the API's `defaultSubscribeAuthModes`
   */
  subscribeAuthModes?: AuthenticationType[];
  /**
   * `APPSYNC_JS` source exporting `onPublish` and/or `onSubscribe`
   * handlers that run on every publish or subscribe in the namespace.
   */
  codeHandlers?: string;
  /**
   * Handlers that hand publish or subscribe events to a data source
   * instead of code.
   */
  handlerConfigs?: appsync.HandlerConfigs;
  /**
   * Tags to apply to the namespace. Merged with internal Alchemy tags.
   */
  tags?: Record<string, string>;
}

export interface AppSyncChannelNamespace extends Resource<
  "AWS.AppSync.ChannelNamespace",
  ChannelNamespaceProps,
  {
    /** The Event API this namespace belongs to. */
    apiId: string;
    /** The namespace name. */
    name: string;
    /** The namespace's ARN. */
    channelNamespaceArn: string;
  },
  never,
  Providers
> {}

/**
 * A channel namespace of an AppSync {@link EventApi}. Clients publish and
 * subscribe to channels under `/{name}/...`; the namespace can narrow the
 * API's default authorization modes and run handlers on each event.
 * ### Creating a Channel Namespace
 * **Example:** A namespace with the API's default authorization
 * ```typescript
 * const api = yield* AppSync.EventApi("Events", {});
 * const ns = yield* AppSync.ChannelNamespace("Updates", { api, name: "updates" });
 * ```
 *
 * **Example:** Only IAM may publish; subscribers use the API's defaults
 * ```typescript
 * const ns = yield* AppSync.ChannelNamespace("Updates", {
 *   api,
 *   name: "updates",
 *   publishAuthModes: ["AWS_IAM"],
 * });
 * ```
 *
 * ### Event Handlers
 * **Example:** Drop events without a payload
 * ```typescript
 * const ns = yield* AppSync.ChannelNamespace("Updates", {
 *   api,
 *   name: "updates",
 *   codeHandlers: `
 *     export function onPublish(ctx) {
 *       return ctx.events.filter((event) => event.payload != null);
 *     }
 *   `,
 * });
 * ```
 *
 * @resource
 */
export const ChannelNamespaceResource = Resource<AppSyncChannelNamespace>(
  "AWS.AppSync.ChannelNamespace",
);

export interface ChannelNamespaceInputProps extends Omit<
  {
    [K in keyof ChannelNamespaceProps]?: Input<ChannelNamespaceProps[K]>;
  },
  "apiId"
> {
  /**
   * The `EventApi` this namespace belongs to (preferred). Alternatively pass
   * a raw `apiId`.
   */
  api?: EventApi;
  apiId?: Input<string>;
}

/**
 * User-facing wrapper for the ChannelNamespace resource. Accepts
 * `api: EventApi` as the idiomatic way to add a namespace to an API.
 */
export const ChannelNamespace = (id: string, props: ChannelNamespaceInputProps = {}) =>
  Effect.gen(function* () {
    const { api, ...rest } = props;
    const apiId = rest.apiId ?? api?.apiId;
    if (!apiId) {
      return yield* Effect.die(
        "ChannelNamespace requires either `api` (preferred) or an explicit `apiId`.",
      );
    }
    return yield* ChannelNamespaceResource(id, { ...rest, apiId } as any);
  });

const sortedModes = (modes: AuthenticationType[] | appsync.AuthMode[] | undefined) =>
  modes?.map((mode) => (typeof mode === "string" ? mode : mode.authType)).sort();

export const ChannelNamespaceProvider = () =>
  Provider.effect(
    ChannelNamespaceResource,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (
        id: string,
        props: Pick<ChannelNamespaceProps, "name">,
      ) {
        return props.name ?? (yield* createPhysicalName({ id, maxLength: 50 }));
      });

      const getNamespaceSafe = (apiId: string, name: string) =>
        appsync.getChannelNamespace({ apiId, name }).pipe(
          Effect.map((response) => response.channelNamespace),
          Effect.catchTag("NotFoundException", () => Effect.undefined),
        );

      const toAttributes = (
        apiId: string,
        ns: appsync.ChannelNamespace,
      ): AppSyncChannelNamespace["Attributes"] => ({
        apiId,
        name: ns.name!,
        channelNamespaceArn: ns.channelNamespaceArn!,
      });

      /**
       * Whether the observed namespace differs from the props it manages.
       * Unset props are left to AWS, so they never count as drift.
       */
      const drifted = (observed: appsync.ChannelNamespace, news: ChannelNamespaceProps) =>
        (news.publishAuthModes !== undefined &&
          !deepEqual(sortedModes(observed.publishAuthModes), sortedModes(news.publishAuthModes))) ||
        (news.subscribeAuthModes !== undefined &&
          !deepEqual(
            sortedModes(observed.subscribeAuthModes),
            sortedModes(news.subscribeAuthModes),
          )) ||
        (observed.codeHandlers ?? undefined) !== news.codeHandlers ||
        (news.handlerConfigs !== undefined &&
          !deepEqual(
            JSON.parse(JSON.stringify(observed.handlerConfigs ?? {})),
            JSON.parse(JSON.stringify(news.handlerConfigs)),
          ));

      return ChannelNamespaceResource.Provider.of({
        stables: ["apiId", "name", "channelNamespaceArn"],

        // Sub-resource keyed entirely by its Event API (apiId) with no global
        // enumeration API of its own — nuke reaches it through the parent's
        // deletion, so enumeration returns empty per the ProviderService
        // doctrine.
        list: () => Effect.succeed([]),

        read: Effect.fn(function* ({ id, olds, output }) {
          const apiId = output?.apiId ?? olds?.apiId;
          if (apiId === undefined) return undefined;
          const name = output?.name ?? (yield* createName(id, olds ?? {}));
          const ns = yield* getNamespaceSafe(apiId, name);
          if (ns?.name == null) return undefined;
          return toAttributes(apiId, ns);
        }),

        diff: Effect.fn(function* ({ id, news, olds }) {
          if (!isResolved(news)) return undefined;
          const oldName = yield* createName(id, olds ?? {});
          const newName = yield* createName(id, news ?? {});
          if (news.apiId !== olds.apiId || oldName !== newName) {
            return { action: "replace" } as const;
          }
          // auth modes/handlers/tags converge via updateChannelNamespace
        }),

        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const apiId = output?.apiId ?? news.apiId;
          const name = output?.name ?? (yield* createName(id, news));
          const desiredTags = { ...news.tags, ...(yield* createInternalTags(id)) };
          const desired = {
            apiId,
            name,
            publishAuthModes: news.publishAuthModes?.map((authType) => ({ authType })),
            subscribeAuthModes: news.subscribeAuthModes?.map((authType) => ({ authType })),
            codeHandlers: news.codeHandlers,
            handlerConfigs: news.handlerConfigs,
          };

          // 1. OBSERVE — the namespace is addressed by (apiId, name).
          let observed = yield* getNamespaceSafe(apiId, name);

          // 2. ENSURE
          if (observed?.name == null) {
            const created = yield* retryConcurrentModification(
              appsync.createChannelNamespace({ ...desired, tags: desiredTags }),
            );
            observed = created.channelNamespace!;
            yield* session.note(`Created channel namespace ${name}`);
          } else if (drifted(observed, news)) {
            // 3. SYNC — auth modes and handlers in one update call.
            const updated = yield* retryConcurrentModification(
              appsync.updateChannelNamespace(desired),
            );
            observed = updated.channelNamespace ?? observed;
            yield* session.note(`Updated channel namespace ${name}`);
          }

          // 3b. SYNC TAGS — against OBSERVED cloud tags.
          if (observed.channelNamespaceArn !== undefined) {
            yield* syncAppSyncTags({
              resourceArn: observed.channelNamespaceArn,
              oldTags: tagRecord(observed.tags),
              newTags: desiredTags,
            });
          }

          return toAttributes(apiId, observed);
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* retryConcurrentModification(
            appsync
              .deleteChannelNamespace({ apiId: output.apiId, name: output.name })
              .pipe(Effect.catchTag("NotFoundException", () => Effect.void)),
          );
        }),
      });
    }),
  );
