import * as shield from "@distilled.cloud/bunny/shield";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";
import {
  desiredMatch,
  nameOf,
  observedMatch,
  ruleName,
  type RuleMatchProps,
  sameJson,
  ShieldUnexpectedResponse,
  withShieldZoneCreateLock,
} from "./internal.ts";

// The index of each name is bunny.net's numeric enum value.
const ACTIONS = ["", "rateLimit", "log", "challenge"] as const;
const COUNTER_KEYS = [
  "ip",
  "host",
  "country",
  "city",
  "asn",
  "organization",
  "ja4",
  "ipJa4",
] as const;

/**
 * What Shield does once the limit is exceeded: refuse the client's requests
 * for `blockTime` (`rateLimit`), only record it (`log`), or ask the visitor
 * to prove they are human (`challenge`, Advanced plan or higher).
 */
export type RateLimitAction = Exclude<(typeof ACTIONS)[number], "">;

/**
 * What requests are counted per: the client's IP address, the `Host`
 * header, or (Advanced plan or higher) the country, city, ASN, organization, JA4 TLS
 * fingerprint, or IP address and JA4 together.
 */
export type RateLimitCounterKey = (typeof COUNTER_KEYS)[number];

/** Length of the counting window, in seconds. Above 10 needs the Advanced plan or higher. */
export type RateLimitTimeframe = 1 | 10 | 60 | 300 | 900 | 3600;

/** How long an offending client stays limited, in seconds. Above 60 needs the Advanced plan or higher. */
export type RateLimitBlockTime = 30 | 60 | 300 | 900 | 1800 | 3600;

export interface RateLimitProps extends RuleMatchProps {
  /**
   * Id of the Shield zone the rate limit belongs to.
   *
   * Changing it replaces the rate limit.
   */
  shieldZoneId: number;
  /**
   * Name of the rate limit, shown in the dashboard: letters, digits and
   * spaces only. If omitted, a unique name is generated.
   */
  name?: string;
  /** Description shown in the dashboard: letters, digits and spaces only. */
  description?: string;
  /**
   * What Shield does once the limit is exceeded.
   * @default "rateLimit"
   */
  action?: RateLimitAction;
  /** Number of matching requests allowed within `timeframe`. */
  requestCount: number;
  /** Length of the counting window, in seconds. The Basic plan allows 1 and 10. */
  timeframe: RateLimitTimeframe;
  /** How long an offending client stays limited, in seconds. The Basic plan allows 30 and 60. */
  blockTime: RateLimitBlockTime;
  /**
   * What requests are counted per.
   * @default "ip"
   */
  counterKey?: RateLimitCounterKey;
}

export interface RateLimitAttributes {
  /** Id of the Shield zone the rate limit belongs to. */
  shieldZoneId: number;
  /** Numeric id of the rate limit. */
  rateLimitId: number;
  /** Name of the rate limit. */
  name: string;
  /** What Shield does once the limit is exceeded. */
  action: RateLimitAction;
}

export type RateLimit = Resource<
  "Bunny.Shield.RateLimit",
  RateLimitProps,
  RateLimitAttributes,
  never,
  Providers
>;

/**
 * A rate limit on a bunny.net Shield zone: requests that match its
 * conditions are counted per client, and a client that sends more than
 * `requestCount` of them within `timeframe` is limited for `blockTime`.
 *
 * A rate limit belongs to its Shield zone. The Basic plan allows two per
 * zone, a `timeframe` of at most 10 seconds and a `blockTime` of at most a
 * minute; more than that fails the deploy with bunny.net's plan error. The
 * Advanced plan allows 10 per zone (Business 25) with every `timeframe`,
 * `blockTime`, `counterKey` and the `challenge` action.
 *
 * :::caution
 * Changing `shieldZoneId` replaces the rate limit: it is created on the new
 * Shield zone and deleted from the old one.
 * :::
 * @see https://bunny.net/docs/shield/rate-limiting
 *
 * ### Creating a rate limit
 * **Example:** Ten login attempts per ten seconds for each IP address
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 * });
 * const shield = yield* Bunny.Shield.Zone("Shield", {
 *   pullZoneId: cdn.pullZoneId,
 * });
 * const login = yield* Bunny.Shield.RateLimit("Login", {
 *   shieldZoneId: shield.shieldZoneId,
 *   conditions: [{ variable: "requestUri", operator: "beginsWith", value: "/login" }],
 *   requestCount: 10,
 *   timeframe: 10,
 *   blockTime: 60,
 * });
 * ```
 *
 * ### Combining conditions
 * **Example:** Limit `POST` requests from command-line clients, counted per host
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 * });
 * const shield = yield* Bunny.Shield.Zone("Shield", {
 *   pullZoneId: cdn.pullZoneId,
 * });
 * const scripted = yield* Bunny.Shield.RateLimit("ScriptedPosts", {
 *   shieldZoneId: shield.shieldZoneId,
 *   description: "curl may post once a second",
 *   conditions: [
 *     { variable: "requestHeaders", variableKey: "User-Agent", operator: "contains", value: "curl" },
 *     { variable: "requestMethod", operator: "strEq", value: "POST" },
 *   ],
 *   transformations: ["lowercase"],
 *   requestCount: 1,
 *   timeframe: 1,
 *   blockTime: 30,
 *   counterKey: "host",
 * });
 * ```
 *
 * ### Observing before enforcing
 * **Example:** Record clients that exceed the limit without limiting them
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 * });
 * const shield = yield* Bunny.Shield.Zone("Shield", {
 *   pullZoneId: cdn.pullZoneId,
 * });
 * const api = yield* Bunny.Shield.RateLimit("Api", {
 *   shieldZoneId: shield.shieldZoneId,
 *   action: "log",
 *   severity: "warning",
 *   conditions: [{ variable: "requestUri", operator: "beginsWith", value: "/api/" }],
 *   requestCount: 100,
 *   timeframe: 10,
 *   blockTime: 30,
 * });
 * ```
 *
 * @resource
 * @product Shield
 */
export const RateLimit = Resource<RateLimit>("Bunny.Shield.RateLimit");

const desiredConfiguration = (news: RateLimitProps) => ({
  ...desiredMatch(news),
  actionType: ACTIONS.indexOf(news.action ?? "rateLimit"),
  requestCount: news.requestCount,
  counterKeyType: COUNTER_KEYS.indexOf(news.counterKey ?? "ip"),
  timeframe: news.timeframe,
  blockTime: news.blockTime,
});

const observedConfiguration = (rule: shield.CreateWafRateLimitRuleModel | undefined) => ({
  ...observedMatch(rule),
  actionType: rule?.actionType ?? 0,
  requestCount: rule?.requestCount ?? 0,
  counterKeyType: rule?.counterKeyType ?? 0,
  timeframe: rule?.timeframe ?? 0,
  blockTime: rule?.blockTime ?? 0,
});

export const RateLimitProvider = () =>
  Provider.effect(
    RateLimit,
    Effect.gen(function* () {
      const create = yield* shield.createRateLimit;
      const get = yield* shield.getRateLimit;
      const update = yield* shield.updateRateLimit;
      const del = yield* shield.deleteRateLimit;
      const list = yield* shield.getRateLimits;

      // By the id in state, else by name among the zone's rate limits: a
      // create whose state write was lost is found again instead of doubled.
      const observe = Effect.fn(function* (
        shieldZoneId: number,
        rateLimitId: number | undefined,
        name: string,
      ) {
        if (rateLimitId !== undefined) {
          const rule = yield* get({ id: rateLimitId }).pipe(
            Effect.catchTag("RateLimitNotFound", () => Effect.undefined),
          );
          if (rule?.id !== undefined && rule.shieldZoneId === shieldZoneId) return rule;
        }
        const found = yield* list.items({ shieldZoneId, page: 1, perPage: 100 }).pipe(
          Stream.filter((rule) => rule.ruleName === name),
          Stream.runHead,
        );
        return found._tag === "Some" ? found.value : undefined;
      });

      const toAttrs = Effect.fn(function* (shieldZoneId: number, rule: shield.RateLimitRule) {
        const action = nameOf(ACTIONS, rule.ruleConfiguration?.actionType);
        if (rule.id === undefined || !rule.ruleName || !action) {
          return yield* new ShieldUnexpectedResponse({
            message: `bunny.net answered a rate limit of Shield zone ${shieldZoneId} without its id, name or action`,
          });
        }
        return {
          shieldZoneId,
          rateLimitId: rule.id,
          name: rule.ruleName,
          action,
        } satisfies RateLimitAttributes;
      });

      return {
        stables: ["shieldZoneId", "rateLimitId"],

        // Rate limits go away with their Shield zone, which goes away with
        // the pull zone `PullZone`'s list already enumerates.
        list: () => Effect.succeed([]),

        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news) || !output) return undefined;
          return news.shieldZoneId !== output.shieldZoneId
            ? ({ action: "replace" } as const)
            : undefined;
        }),

        // A rate limit is owned through its Shield zone.
        read: Effect.fn(function* ({ id, olds, output }) {
          const shieldZoneId = output?.shieldZoneId ?? olds?.shieldZoneId;
          if (shieldZoneId === undefined) return undefined;
          const name = output?.name ?? (yield* ruleName(id, olds?.name));
          const rule = yield* observe(shieldZoneId, output?.rateLimitId, name);
          return rule ? yield* toAttrs(shieldZoneId, rule) : undefined;
        }),

        reconcile: Effect.fn(function* ({ id, news, output }) {
          const shieldZoneId = news.shieldZoneId;
          const name = yield* ruleName(id, news.name);
          const body = {
            ruleName: name,
            ruleDescription: news.description ?? "",
            ruleConfiguration: desiredConfiguration(news),
          };

          // Observe, then ensure.
          const observed = yield* observe(
            shieldZoneId,
            output?.shieldZoneId === shieldZoneId ? output.rateLimitId : undefined,
            output?.shieldZoneId === shieldZoneId ? output.name : name,
          );
          if (observed?.id === undefined) {
            const created = yield* create({ shieldZoneId, ...body }).pipe(
              withShieldZoneCreateLock(shieldZoneId),
            );
            return yield* toAttrs(shieldZoneId, created);
          }

          // Sync against the rate limit as the zone has it now.
          const inSync =
            observed.ruleName === name &&
            (observed.ruleDescription ?? "") === body.ruleDescription &&
            sameJson(observedConfiguration(observed.ruleConfiguration), body.ruleConfiguration);
          if (inSync) return yield* toAttrs(shieldZoneId, observed);
          const updated = yield* update({ id: observed.id, ...body });
          return yield* toAttrs(shieldZoneId, updated);
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* del({ id: output.rateLimitId }).pipe(
            Effect.catchTag("RateLimitNotFound", () => Effect.void),
          );
        }),
      };
    }),
  );
