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
const ACTIONS = ["", "block", "log", "challenge", "allow", "bypass"] as const;

/**
 * What Shield does with a request the rule matches: refuse it (`block`),
 * only record it (`log`), ask the visitor to prove they are human
 * (`challenge`), let it through (`allow`), or skip every other WAF rule for
 * it (`bypass`).
 */
export type WafRuleAction = Exclude<(typeof ACTIONS)[number], "">;

export interface WafRuleProps extends RuleMatchProps {
  /**
   * Id of the Shield zone the rule belongs to.
   *
   * Changing it replaces the rule.
   */
  shieldZoneId: number;
  /**
   * Name of the rule, shown in the dashboard: letters, digits and spaces
   * only. If omitted, a unique name is generated.
   */
  name?: string;
  /** Description shown in the dashboard: letters, digits and spaces only. */
  description?: string;
  /** What Shield does with a request the rule matches. */
  action: WafRuleAction;
}

export interface WafRuleAttributes {
  /** Id of the Shield zone the rule belongs to. */
  shieldZoneId: number;
  /** Numeric id of the custom WAF rule. */
  wafRuleId: number;
  /** Name of the rule. */
  name: string;
  /** What Shield does with a request the rule matches. */
  action: WafRuleAction;
}

export type WafRule = Resource<
  "Bunny.Shield.WafRule",
  WafRuleProps,
  WafRuleAttributes,
  never,
  Providers
>;

/**
 * A custom WAF rule on a bunny.net Shield zone: a request that matches its
 * conditions is blocked, challenged, logged, allowed, or exempted from the
 * managed rules.
 *
 * A rule belongs to its Shield zone. Custom WAF rules need the Advanced
 * Shield plan or higher: on the free Basic plan the zone's limit is zero,
 * and creating one fails the deploy with `CustomWafRuleLimitReached`. The
 * Advanced plan allows 10 rules per zone with up to 10 conditions each, and
 * every variable, operator and action; the Business plan allows 25 rules.
 *
 * :::caution
 * Changing `shieldZoneId` replaces the rule: it is created on the new Shield
 * zone and deleted from the old one.
 * :::
 * @see https://bunny.net/docs/shield/custom-waf-rule
 *
 * ### Creating a custom WAF rule
 * **Example:** Block every request to the admin area
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 * });
 * const shield = yield* Bunny.Shield.Zone("Shield", {
 *   pullZoneId: cdn.pullZoneId,
 * });
 * const admin = yield* Bunny.Shield.WafRule("BlockAdmin", {
 *   shieldZoneId: shield.shieldZoneId,
 *   action: "block",
 *   conditions: [{ variable: "requestUri", operator: "beginsWith", value: "/admin" }],
 * });
 * ```
 *
 * ### Combining conditions
 * **Example:** Allow the admin area only from the office network
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 * });
 * const shield = yield* Bunny.Shield.Zone("Shield", {
 *   pullZoneId: cdn.pullZoneId,
 * });
 * const admin = yield* Bunny.Shield.WafRule("AdminFromOffice", {
 *   shieldZoneId: shield.shieldZoneId,
 *   description: "The admin area is reachable from the office only",
 *   action: "block",
 *   severity: "critical",
 *   transformations: ["lowercase", "normalizePath"],
 *   conditions: [
 *     { variable: "requestUri", operator: "beginsWith", value: "/admin" },
 *     { variable: "remoteAddr", operator: "ipMatch", value: "203.0.113.0/24", negate: true },
 *   ],
 * });
 * ```
 *
 * ### Exempting trusted traffic
 * **Example:** Skip the WAF for a monitoring service's user agent
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 * });
 * const shield = yield* Bunny.Shield.Zone("Shield", {
 *   pullZoneId: cdn.pullZoneId,
 * });
 * const monitoring = yield* Bunny.Shield.WafRule("AllowMonitoring", {
 *   shieldZoneId: shield.shieldZoneId,
 *   action: "bypass",
 *   conditions: [
 *     {
 *       variable: "requestHeaders",
 *       variableKey: "User-Agent",
 *       operator: "contains",
 *       value: "uptime-probe",
 *     },
 *   ],
 * });
 * ```
 *
 * @resource
 * @product Shield
 */
export const WafRule = Resource<WafRule>("Bunny.Shield.WafRule");

export const WafRuleProvider = () =>
  Provider.effect(
    WafRule,
    Effect.gen(function* () {
      const create = yield* shield.createCustomWAFRule;
      const get = yield* shield.getCustomWAFRule;
      const update = yield* shield.updateCustomWAFRule;
      const del = yield* shield.deleteCustomWAFRule;
      const list = yield* shield.getCustomWAFRules;

      // By the id in state, else by name among the zone's rules: a create
      // whose state write was lost is found again instead of doubled.
      const observe = Effect.fn(function* (
        shieldZoneId: number,
        wafRuleId: number | undefined,
        name: string,
      ) {
        if (wafRuleId !== undefined) {
          const rule = yield* get({ id: wafRuleId }).pipe(
            Effect.catchTag("CustomWafRuleNotFound", () => Effect.undefined),
          );
          if (rule?.id !== undefined && rule.shieldZoneId === shieldZoneId) return rule;
        }
        const found = yield* list.items({ shieldZoneId, page: 1, perPage: 100 }).pipe(
          Stream.filter((rule) => rule.ruleName === name),
          Stream.runHead,
        );
        return found._tag === "Some" ? found.value : undefined;
      });

      const toAttrs = Effect.fn(function* (shieldZoneId: number, rule: shield.CustomWafRule) {
        const action = nameOf(ACTIONS, rule.ruleConfiguration?.actionType);
        if (rule.id === undefined || !rule.ruleName || !action) {
          return yield* new ShieldUnexpectedResponse({
            message: `bunny.net answered a custom WAF rule of Shield zone ${shieldZoneId} without its id, name or action`,
          });
        }
        return {
          shieldZoneId,
          wafRuleId: rule.id,
          name: rule.ruleName,
          action,
        } satisfies WafRuleAttributes;
      });

      return {
        stables: ["shieldZoneId", "wafRuleId"],

        // Custom WAF rules go away with their Shield zone, which goes away
        // with the pull zone `PullZone`'s list already enumerates.
        list: () => Effect.succeed([]),

        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news) || !output) return undefined;
          return news.shieldZoneId !== output.shieldZoneId
            ? ({ action: "replace" } as const)
            : undefined;
        }),

        // A rule is owned through its Shield zone.
        read: Effect.fn(function* ({ id, olds, output }) {
          const shieldZoneId = output?.shieldZoneId ?? olds?.shieldZoneId;
          if (shieldZoneId === undefined) return undefined;
          const name = output?.name ?? (yield* ruleName(id, olds?.name));
          const rule = yield* observe(shieldZoneId, output?.wafRuleId, name);
          return rule ? yield* toAttrs(shieldZoneId, rule) : undefined;
        }),

        reconcile: Effect.fn(function* ({ id, news, output }) {
          const shieldZoneId = news.shieldZoneId;
          const name = yield* ruleName(id, news.name);
          const body = {
            ruleName: name,
            ruleDescription: news.description ?? "",
            ruleConfiguration: {
              ...desiredMatch(news),
              actionType: ACTIONS.indexOf(news.action),
            },
          };

          // Observe, then ensure.
          const observed = yield* observe(
            shieldZoneId,
            output?.shieldZoneId === shieldZoneId ? output.wafRuleId : undefined,
            output?.shieldZoneId === shieldZoneId ? output.name : name,
          );
          if (observed?.id === undefined) {
            const created = yield* create({ shieldZoneId, ...body }).pipe(
              withShieldZoneCreateLock(shieldZoneId),
            );
            return yield* toAttrs(shieldZoneId, created);
          }

          // Sync against the rule as the zone has it now.
          const inSync =
            observed.ruleName === name &&
            (observed.ruleDescription ?? "") === body.ruleDescription &&
            sameJson(
              {
                ...observedMatch(observed.ruleConfiguration),
                actionType: observed.ruleConfiguration?.actionType ?? 0,
              },
              body.ruleConfiguration,
            );
          if (inSync) return yield* toAttrs(shieldZoneId, observed);
          const updated = yield* update({ id: observed.id, ...body });
          return yield* toAttrs(shieldZoneId, updated);
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* del({ id: output.wafRuleId }).pipe(
            Effect.catchTag("CustomWafRuleNotFound", () => Effect.void),
          );
        }),
      };
    }),
  );
