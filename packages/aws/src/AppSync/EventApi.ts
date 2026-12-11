import * as appsync from "@distilled.cloud/aws/appsync";
import { Unowned } from "alchemy/AdoptPolicy";
import { deepEqual } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { AWSEnvironment } from "../Environment.ts";
import type { Providers } from "../Providers.ts";
import {
  retryConcurrentModification,
  syncAppSyncTags,
  tagRecord,
  toWireLambdaAuthorizerConfig,
  toWireOidcConfig,
} from "./common.ts";
import type {
  AuthenticationType,
  LambdaAuthorizerConfig,
  OpenIDConnectAuthConfig,
} from "./GraphqlApi.ts";

/**
 * An authorization mode an Event API accepts. Connecting, publishing and
 * subscribing each pick from the modes configured here.
 */
export interface EventAuthProvider {
  /** The authorization type. */
  authType: AuthenticationType;
  /** Cognito user pool config (for `AMAZON_COGNITO_USER_POOLS`). */
  cognitoConfig?: {
    /** The Cognito user pool ID. */
    userPoolId: string;
    /**
     * The region the user pool lives in.
     * @default the ambient AWS region
     */
    awsRegion?: string;
    /** Regular expression matching allowed user pool app client IDs. */
    appIdClientRegex?: string;
  };
  /** OIDC config (for `OPENID_CONNECT`). */
  openIDConnectConfig?: OpenIDConnectAuthConfig;
  /**
   * Lambda authorizer config (for `AWS_LAMBDA`). AppSync must be allowed to
   * invoke the function — attach a `Lambda.Permission` with principal
   * `appsync.amazonaws.com`.
   */
  lambdaAuthorizerConfig?: LambdaAuthorizerConfig;
}

export interface EventApiProps {
  /**
   * Name of the API. If omitted, a deterministic physical name is generated
   * from the app, stage, and logical ID. Names are mutable.
   */
  name?: string;
  /**
   * The authorization modes the API accepts.
   * @default [{ authType: "API_KEY" }]
   */
  authProviders?: EventAuthProvider[];
  /**
   * The modes a client may use to open the WebSocket connection.
   * @default every mode in `authProviders`
   */
  connectionAuthModes?: AuthenticationType[];
  /**
   * The modes allowed to publish to a channel namespace that sets none.
   * @default every mode in `authProviders`
   */
  defaultPublishAuthModes?: AuthenticationType[];
  /**
   * The modes allowed to subscribe to a channel namespace that sets none.
   * @default every mode in `authProviders`
   */
  defaultSubscribeAuthModes?: AuthenticationType[];
  /**
   * CloudWatch Logs configuration. Requires a role AppSync can assume with
   * log-delivery permissions.
   */
  logConfig?: appsync.EventLogConfig;
  /** The owner contact information for the API. */
  ownerContact?: string;
  /**
   * Tags to apply to the API. Merged with internal Alchemy tags.
   */
  tags?: Record<string, string>;
}

export interface EventApi extends Resource<
  "AWS.AppSync.EventApi",
  EventApiProps,
  {
    /** The unique API ID. */
    apiId: string;
    /** The API's ARN. */
    apiArn: string;
    /** The API name. */
    name: string;
    /** The HTTP host clients publish to, e.g. `{id}.appsync-api.{region}.amazonaws.com`. */
    httpDns: string;
    /** The real-time host clients subscribe on, e.g. `{id}.appsync-realtime-api.{region}.amazonaws.com`. */
    realtimeDns: string;
    /** The HTTP publish endpoint (`https://{httpDns}/event`). */
    httpEndpoint: string;
    /** The WebSocket endpoint (`wss://{realtimeDns}/event/realtime`). */
    realtimeEndpoint: string;
  },
  never,
  Providers
> {}

/**
 * An AWS AppSync Event API: serverless WebSocket pub/sub.
 *
 * Clients subscribe to channels over a WebSocket and anyone allowed to
 * publish posts events to them over HTTP or the same WebSocket. Channels
 * live in a {@link ChannelNamespace}, which can narrow who publishes and
 * subscribes and attach event handlers.
 * ### Creating an Event API
 * **Example:** API-key authenticated API with one namespace
 * ```typescript
 * import * as AppSync from "@alchemy.run/aws/AppSync";
 *
 * const api = yield* AppSync.EventApi("Events", {});
 * const ns = yield* AppSync.ChannelNamespace("Default", { api, name: "default" });
 * const key = yield* AppSync.ApiKey("Key", { api });
 * // clients connect to api.realtimeEndpoint and subscribe to /default/*
 * ```
 *
 * ### Authorization Modes
 * **Example:** Browsers subscribe through a Lambda authorizer, servers publish with IAM
 * ```typescript
 * const api = yield* AppSync.EventApi("Events", {
 *   authProviders: [
 *     { authType: "AWS_LAMBDA", lambdaAuthorizerConfig: { authorizerUri: authorizer.functionArn } },
 *     { authType: "AWS_IAM" },
 *   ],
 *   defaultPublishAuthModes: ["AWS_IAM"],
 *   defaultSubscribeAuthModes: ["AWS_LAMBDA"],
 * });
 * yield* AWS.Lambda.Permission("AppSyncInvoke", {
 *   functionName: authorizer.functionName,
 *   principal: "appsync.amazonaws.com",
 *   action: "lambda:InvokeFunction",
 *   sourceArn: api.apiArn,
 * });
 * ```
 *
 * @resource
 */
export const EventApi = Resource<EventApi>("AWS.AppSync.EventApi");

const defaultAuthProviders: EventAuthProvider[] = [{ authType: "API_KEY" }];

const toWireAuthModes = (modes: AuthenticationType[]): appsync.AuthMode[] =>
  modes.map((authType) => ({ authType }));

const toWireAuthProviders = (
  providers: EventAuthProvider[],
  region: string,
): appsync.AuthProvider[] =>
  providers.map((provider) => ({
    authType: provider.authType,
    cognitoConfig:
      provider.cognitoConfig === undefined
        ? undefined
        : {
            userPoolId: provider.cognitoConfig.userPoolId,
            awsRegion: provider.cognitoConfig.awsRegion ?? region,
            appIdClientRegex: provider.cognitoConfig.appIdClientRegex,
          },
    openIDConnectConfig: toWireOidcConfig(provider.openIDConnectConfig),
    lambdaAuthorizerConfig: toWireLambdaAuthorizerConfig(provider.lambdaAuthorizerConfig),
  }));

const byAuthType = (a: { authType: string }, b: { authType: string }) =>
  a.authType.localeCompare(b.authType);

/**
 * Canonicalize the mutable surface of an API so observed and desired states
 * compare structurally: undefined members dropped, modes in a fixed order,
 * and the authorizer TTL AWS fills in (300) made explicit.
 */
const eventSurface = (api: {
  name?: string;
  ownerContact?: string;
  eventConfig?: appsync.EventConfig;
}) =>
  JSON.parse(
    JSON.stringify({
      name: api.name,
      ownerContact: api.ownerContact,
      authProviders: api.eventConfig?.authProviders
        .map((provider) => ({
          ...provider,
          lambdaAuthorizerConfig:
            provider.lambdaAuthorizerConfig === undefined
              ? undefined
              : {
                  ...provider.lambdaAuthorizerConfig,
                  authorizerResultTtlInSeconds:
                    provider.lambdaAuthorizerConfig.authorizerResultTtlInSeconds ?? 300,
                },
        }))
        .sort(byAuthType),
      connectionAuthModes: api.eventConfig?.connectionAuthModes.slice().sort(byAuthType),
      defaultPublishAuthModes: api.eventConfig?.defaultPublishAuthModes.slice().sort(byAuthType),
      defaultSubscribeAuthModes: api.eventConfig?.defaultSubscribeAuthModes
        .slice()
        .sort(byAuthType),
      logConfig: api.eventConfig?.logConfig,
    }),
  );

export const EventApiProvider = () =>
  Provider.effect(
    EventApi,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (id: string, props: Pick<EventApiProps, "name">) {
        return props.name ?? (yield* createPhysicalName({ id, maxLength: 50 }));
      });

      const getApiSafe = (apiId: string) =>
        appsync.getApi({ apiId }).pipe(
          Effect.map((response) => response.api),
          Effect.catchTag("NotFoundException", () => Effect.undefined),
        );

      const listEventApis = appsync.listApis.pages({}).pipe(
        Stream.runCollect,
        Effect.map((pages) => Array.from(pages).flatMap((page) => page.apis ?? [])),
      );

      /** Find an API by exact name (fallback when no apiId is cached). */
      const findApiByName = Effect.fn(function* (name: string) {
        return (yield* listEventApis).find((api) => api.name === name);
      });

      const toAttributes = (api: appsync.Api): EventApi["Attributes"] => {
        const httpDns = api.dns?.HTTP ?? "";
        const realtimeDns = api.dns?.REALTIME ?? "";
        return {
          apiId: api.apiId!,
          apiArn: api.apiArn!,
          name: api.name!,
          httpDns,
          realtimeDns,
          httpEndpoint: `https://${httpDns}/event`,
          realtimeEndpoint: `wss://${realtimeDns}/event/realtime`,
        };
      };

      return EventApi.Provider.of({
        stables: ["apiId", "apiArn", "httpDns", "realtimeDns", "httpEndpoint", "realtimeEndpoint"],

        list: () =>
          listEventApis.pipe(
            Effect.map((apis) => apis.filter((api) => api.apiId != null).map(toAttributes)),
          ),

        read: Effect.fn(function* ({ id, olds, output }) {
          const api =
            output?.apiId !== undefined
              ? yield* getApiSafe(output.apiId)
              : yield* findApiByName(yield* createName(id, olds ?? {}));
          if (api?.apiId == null) return undefined;
          const attrs = toAttributes(api);
          return (yield* hasAlchemyTags(id, tagRecord(api.tags))) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const { region } = yield* AWSEnvironment.current;
          const name = news.name ?? (yield* createName(id, news));
          const desiredTags = { ...news.tags, ...(yield* createInternalTags(id)) };
          const authProviders = news.authProviders ?? defaultAuthProviders;
          const allModes = authProviders.map((provider) => provider.authType);

          const desired = {
            name,
            ownerContact: news.ownerContact,
            eventConfig: {
              authProviders: toWireAuthProviders(authProviders, region),
              connectionAuthModes: toWireAuthModes(news.connectionAuthModes ?? allModes),
              defaultPublishAuthModes: toWireAuthModes(news.defaultPublishAuthModes ?? allModes),
              defaultSubscribeAuthModes: toWireAuthModes(
                news.defaultSubscribeAuthModes ?? allModes,
              ),
              logConfig: news.logConfig,
            },
          };

          // 1. OBSERVE — the cached apiId is only a hint; fall back to a
          //    name scan so interrupted deploys converge.
          let observed =
            output?.apiId !== undefined
              ? yield* getApiSafe(output.apiId)
              : yield* findApiByName(name);

          // 2. ENSURE
          if (observed?.apiId == null) {
            const created = yield* retryConcurrentModification(
              appsync.createApi({ ...desired, tags: desiredTags }),
            );
            observed = created.api!;
            yield* session.note(`Created Event API ${observed.apiId}`);
          } else if (!deepEqual(eventSurface(observed), eventSurface(desired))) {
            // 3. SYNC — one update call when name, owner or auth drifted.
            const updated = yield* retryConcurrentModification(
              appsync.updateApi({ apiId: observed.apiId, ...desired }),
            );
            observed = updated.api ?? observed;
            yield* session.note(`Updated Event API ${observed.apiId}`);
          }

          // 3b. SYNC TAGS — against OBSERVED cloud tags.
          if (observed.apiArn !== undefined) {
            yield* syncAppSyncTags({
              resourceArn: observed.apiArn,
              oldTags: tagRecord(observed.tags),
              newTags: desiredTags,
            });
          }

          return toAttributes(observed);
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* retryConcurrentModification(
            appsync
              .deleteApi({ apiId: output.apiId })
              .pipe(Effect.catchTag("NotFoundException", () => Effect.void)),
          );
        }),
      });
    }),
  );
