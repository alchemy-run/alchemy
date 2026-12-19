import * as core from "@distilled.cloud/bunny/core";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { Providers } from "../Providers.ts";
import { withPullZoneLock } from "./internal.ts";

/** bunny.net answered an edge rule without its GUID. */
export class EdgeRuleUnexpectedResponse extends Data.TaggedError("EdgeRuleUnexpectedResponse")<{
  readonly message: string;
}> {}

// The index of each name is bunny.net's numeric enum value.
const ACTION_TYPES = [
  "forceSsl",
  "redirect",
  "originUrl",
  "overrideCacheTime",
  "blockRequest",
  "setResponseHeader",
  "setRequestHeader",
  "forceDownload",
  "disableTokenAuthentication",
  "enableTokenAuthentication",
  "overrideCacheTimePublic",
  "ignoreQueryString",
  "disableOptimizer",
  "forceCompression",
  "setStatusCode",
  "bypassPermaCache",
  "overrideBrowserCacheTime",
  "originStorage",
  "setNetworkRateLimit",
  "setConnectionLimit",
  "setRequestsPerSecondLimit",
  "runEdgeScript",
  "originMagicContainers",
  "disableWaf",
  "retryOrigin",
  "overrideBrowserCacheResponseHeader",
  "removeBrowserCacheResponseHeader",
  "disableShieldChallenge",
  "disableShield",
  "disableShieldBotDetection",
  "bypassAwsS3Authentication",
  "disableShieldAccessLists",
  "disableShieldRateLimiting",
  "enableRequestCoalescing",
  "disableRequestCoalescing",
  "useLoadBalancer",
  "forceLoadBalancerStickySessionMode",
  "stripCookies",
] as const;

const TRIGGER_TYPES = [
  "url",
  "requestHeader",
  "responseHeader",
  "urlExtension",
  "countryCode",
  "remoteIp",
  "urlQueryString",
  "randomChance",
  "statusCode",
  "requestMethod",
  "cookieValue",
  "countryStateCode",
  "originRetryAttemptCount",
  "originConnectionError",
] as const;

const MATCHING_TYPES = ["any", "all", "none"] as const;

/**
 * What an edge rule does. The parameters each action reads are listed in
 * bunny.net's edge rule reference; the common ones: `redirect` (URL, status
 * code), `originUrl` (URL), `overrideCacheTime` (seconds),
 * `setResponseHeader` / `setRequestHeader` (name, value), `setStatusCode`
 * (code), `blockRequest` and `forceSsl` (none).
 */
export type EdgeRuleActionType = (typeof ACTION_TYPES)[number];

/** What an edge rule trigger inspects. */
export type EdgeRuleTriggerType = (typeof TRIGGER_TYPES)[number];

/** How several patterns, or several triggers, combine. */
export type EdgeRuleMatchingType = (typeof MATCHING_TYPES)[number];

export interface EdgeRuleAction {
  /** What the action does. */
  actionType: EdgeRuleActionType;
  /** First parameter of the action, e.g. the header name or the redirect URL. */
  actionParameter1?: string;
  /** Second parameter of the action, e.g. the header value or the redirect status code. */
  actionParameter2?: string;
  /** Third parameter of the action. */
  actionParameter3?: string;
}

export interface EdgeRuleTrigger {
  /** What the trigger inspects. */
  type: EdgeRuleTriggerType;
  /**
   * Patterns the inspected value is matched against, e.g.
   * `https://example.com/api/*` for `url`, `KP` for `countryCode`.
   */
  patternMatches: string[];
  /**
   * Whether `any`, `all` or `none` of the patterns must match.
   * @default "any"
   */
  patternMatchingType?: EdgeRuleMatchingType;
  /** Parameter of the trigger, e.g. the header name for `requestHeader`. */
  parameter1?: string;
}

export interface EdgeRuleProps extends EdgeRuleAction {
  /**
   * Id of the pull zone the rule runs on.
   *
   * Changing it replaces the rule.
   */
  pullZoneId: number;
  /** Conditions that decide whether the rule applies to a request. At least one. */
  triggers: EdgeRuleTrigger[];
  /**
   * Whether `any`, `all` or `none` of the triggers must match.
   * @default "any"
   */
  triggerMatchingType?: EdgeRuleMatchingType;
  /**
   * More actions the rule runs after the first one.
   * @default []
   */
  extraActions?: EdgeRuleAction[];
  /** Description shown in the dashboard. */
  description?: string;
  /**
   * Whether the rule is active.
   * @default true
   */
  enabled?: boolean;
  /**
   * Position of the rule in the zone's execution order. Omit to keep the
   * position bunny.net assigned (new rules go last).
   */
  orderIndex?: number;
}

export interface EdgeRuleAttributes {
  /** Id of the pull zone the rule runs on. */
  pullZoneId: number;
  /** GUID of the edge rule. */
  edgeRuleId: string;
  /** Whether the rule is active. */
  enabled: boolean;
  /** Position of the rule in the zone's execution order. */
  orderIndex: number;
}

export type EdgeRule = Resource<
  "Bunny.CDN.EdgeRule",
  EdgeRuleProps,
  EdgeRuleAttributes,
  never,
  Providers
>;

/**
 * An edge rule on a bunny.net pull zone: when its triggers match a request,
 * the CDN runs its actions (redirect, block, set a header, override the
 * cache time, …).
 *
 * A rule belongs to its pull zone: it is identified by the GUID bunny.net
 * assigns within the zone, and is deleted with the zone.
 *
 * :::caution
 * Changing `pullZoneId` replaces the rule: it is created on the new pull
 * zone and deleted from the old one, so the old zone stops applying it.
 * :::
 * @see https://docs.bunny.net/docs/cdn-edge-rules
 *
 * ### Creating an edge rule
 * **Example:** Add a response header to every file under `/assets/`
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 * });
 * const rule = yield* Bunny.CDN.EdgeRule("AssetsCors", {
 *   pullZoneId: cdn.pullZoneId,
 *   actionType: "setResponseHeader",
 *   actionParameter1: "Access-Control-Allow-Origin",
 *   actionParameter2: "*",
 *   triggers: [{ type: "url", patternMatches: ["https://example.com/assets/*"] }],
 * });
 * ```
 *
 * **Example:** Block a country
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 * });
 * const rule = yield* Bunny.CDN.EdgeRule("BlockCountry", {
 *   pullZoneId: cdn.pullZoneId,
 *   actionType: "blockRequest",
 *   triggers: [{ type: "countryCode", patternMatches: ["KP"] }],
 *   description: "Sanctions",
 * });
 * ```
 *
 * ### Combining triggers and actions
 * **Example:** Cache API responses for a minute, except for POST requests
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 * });
 * const rule = yield* Bunny.CDN.EdgeRule("ApiCache", {
 *   pullZoneId: cdn.pullZoneId,
 *   actionType: "overrideCacheTime",
 *   actionParameter1: "60",
 *   extraActions: [
 *     { actionType: "setResponseHeader", actionParameter1: "X-Cache-Rule", actionParameter2: "api" },
 *   ],
 *   triggerMatchingType: "all",
 *   triggers: [
 *     { type: "url", patternMatches: ["https://example.com/api/*"] },
 *     { type: "requestMethod", patternMatches: ["POST"], patternMatchingType: "none" },
 *   ],
 * });
 * ```
 *
 * ### Disabling a rule
 * **Example:** Keep a rule on the zone without running it
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 * });
 * const rule = yield* Bunny.CDN.EdgeRule("Maintenance", {
 *   pullZoneId: cdn.pullZoneId,
 *   actionType: "setStatusCode",
 *   actionParameter1: "503",
 *   triggers: [{ type: "url", patternMatches: ["*"] }],
 *   enabled: false,
 * });
 * ```
 *
 * @resource
 * @product CDN
 */
export const EdgeRule = Resource<EdgeRule>("Bunny.CDN.EdgeRule");

/** A rule's definition, without its switch and position, in one comparable shape. */
type RuleBody = Pick<
  core.AddOrUpdatePullZoneEdgeRuleRequest,
  | "ActionType"
  | "ActionParameter1"
  | "ActionParameter2"
  | "ActionParameter3"
  | "Triggers"
  | "ExtraActions"
  | "TriggerMatchingType"
  | "Description"
>;

const desiredAction = (action: EdgeRuleAction) => ({
  ActionType: ACTION_TYPES.indexOf(action.actionType),
  ActionParameter1: action.actionParameter1 ?? "",
  ActionParameter2: action.actionParameter2 ?? "",
  ActionParameter3: action.actionParameter3 ?? "",
});

const desiredBody = (news: EdgeRuleProps): RuleBody => ({
  ...desiredAction(news),
  Triggers: news.triggers.map((trigger) => ({
    Type: TRIGGER_TYPES.indexOf(trigger.type),
    PatternMatches: trigger.patternMatches,
    PatternMatchingType: MATCHING_TYPES.indexOf(trigger.patternMatchingType ?? "any"),
    Parameter1: trigger.parameter1 ?? "",
  })),
  ExtraActions: (news.extraActions ?? []).map(desiredAction),
  TriggerMatchingType: MATCHING_TYPES.indexOf(news.triggerMatchingType ?? "any"),
  Description: news.description ?? "",
});

// bunny.net answers an unset parameter as `null` or `""`; both mean unset.
const observedAction = (action: core.EdgeRuleV2ActionModel) => ({
  ActionType: action.ActionType,
  ActionParameter1: action.ActionParameter1 ?? "",
  ActionParameter2: action.ActionParameter2 ?? "",
  ActionParameter3: action.ActionParameter3 ?? "",
});

const observedBody = (rule: core.EdgeRuleV2Model): RuleBody => ({
  ...observedAction(rule),
  Triggers: (rule.Triggers ?? []).map((trigger) => ({
    Type: trigger.Type,
    PatternMatches: trigger.PatternMatches ?? [],
    PatternMatchingType: trigger.PatternMatchingType,
    Parameter1: trigger.Parameter1 ?? "",
  })),
  ExtraActions: (rule.ExtraActions ?? []).map(observedAction),
  TriggerMatchingType: rule.TriggerMatchingType,
  Description: rule.Description ?? "",
});

export const EdgeRuleProvider = () =>
  Provider.effect(
    EdgeRule,
    Effect.gen(function* () {
      const getZone = yield* core.getPullZone;
      const addOrUpdate = yield* core.addOrUpdatePullZoneEdgeRule;
      const setEnabled = yield* core.setPullZoneEdgeRuleEnabled;
      const del = yield* core.deletePullZoneEdgeRule;

      /** The rule as its pull zone lists it; a missing zone has no rules. */
      const observe = (pullZoneId: number, edgeRuleId: string) =>
        getZone({ id: pullZoneId }).pipe(
          Effect.map((zone) => zone.EdgeRules?.find((rule) => rule.Guid === edgeRuleId)),
          Effect.catchTag("PullZoneNotFound", () => Effect.undefined),
        );

      const toAttrs = Effect.fn(function* (pullZoneId: number, rule: core.EdgeRuleV2Model) {
        if (!rule.Guid) {
          return yield* new EdgeRuleUnexpectedResponse({
            message: `bunny.net answered an edge rule of pull zone ${pullZoneId} without its GUID`,
          });
        }
        return {
          pullZoneId,
          edgeRuleId: rule.Guid,
          enabled: rule.Enabled ?? false,
          orderIndex: rule.OrderIndex ?? 0,
        } satisfies EdgeRuleAttributes;
      });

      return {
        stables: ["pullZoneId", "edgeRuleId"],

        // Edge rules are deleted with their pull zone, which `PullZone`'s
        // list already enumerates.
        list: () => Effect.succeed([]),

        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news) || !output) return undefined;
          return news.pullZoneId !== output.pullZoneId
            ? ({ action: "replace" } as const)
            : undefined;
        }),

        // A rule is owned through its pull zone. It has no name: without the
        // GUID from state there is nothing to find it by.
        read: Effect.fn(function* ({ output }) {
          if (!output) return undefined;
          const rule = yield* observe(output.pullZoneId, output.edgeRuleId);
          return rule ? yield* toAttrs(output.pullZoneId, rule) : undefined;
        }),

        reconcile: Effect.fn(
          function* ({ news, output }) {
            const pullZoneId = news.pullZoneId;
            const body = desiredBody(news);
            const enabled = news.enabled ?? true;

            // Observe, then ensure. The GUID is assigned by bunny.net, so a
            // rule is found only through the GUID in state.
            // ponytail: a crash between the create and the state write leaves a
            // duplicate rule on the zone (deleted with the zone); match on the
            // rule's body here if that ever bites.
            const observed =
              output?.pullZoneId === pullZoneId
                ? yield* observe(pullZoneId, output.edgeRuleId)
                : undefined;
            if (!observed) {
              const created = yield* addOrUpdate({
                pullZoneId,
                ...body,
                Enabled: enabled,
                ...(news.orderIndex !== undefined ? { OrderIndex: news.orderIndex } : {}),
              });
              return yield* toAttrs(pullZoneId, created);
            }

            // Sync against the rule as the zone has it now.
            const orderIndex = news.orderIndex ?? observed.OrderIndex;
            const bodyInSync =
              JSON.stringify(observedBody(observed)) === JSON.stringify(body) &&
              observed.OrderIndex === orderIndex;
            if (!bodyInSync) {
              const updated = yield* addOrUpdate({
                pullZoneId,
                Guid: observed.Guid,
                ...body,
                Enabled: enabled,
                OrderIndex: orderIndex,
              });
              return yield* toAttrs(pullZoneId, updated);
            }
            if (observed.Enabled !== enabled && observed.Guid) {
              yield* setEnabled({
                pullZoneId,
                edgeRuleId: observed.Guid,
                Id: pullZoneId,
                Value: enabled,
              });
            }
            return yield* toAttrs(pullZoneId, { ...observed, Enabled: enabled });
          },
          (effect, { news }) => withPullZoneLock(news.pullZoneId)(effect),
        ),

        delete: Effect.fn(
          function* ({ output }) {
            yield* del({ pullZoneId: output.pullZoneId, edgeRuleId: output.edgeRuleId }).pipe(
              Effect.catchTag(["PullZoneNotFound", "PullZoneEdgeRuleNotFound"], () => Effect.void),
            );
          },
          (effect, { output }) => withPullZoneLock(output.pullZoneId)(effect),
        ),
      };
    }),
  );
