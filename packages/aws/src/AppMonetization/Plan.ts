import * as appmonetization from "@distilled.cloud/aws/appmonetization";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";
import {
  canonical,
  inAppMonetizationRegion,
  isSubsetOf,
  listAppIds,
  observeTags,
  publishRemoval,
  retryRevisionConflict,
  syncTags,
} from "./internal.ts";

/** A monetary amount in a single currency. */
export interface Price {
  /** The ISO 4217 currency code, for example `USD`. */
  currencyCode: string;
  /** An arbitrary-precision decimal as a string, for example `"9.99"`. */
  amount: string;
}

/** One band of a tiered schedule: a unit range and its per-unit price. */
export interface TierBand {
  /** The first unit covered by this band. */
  firstUnit: number;
  /** The last unit covered by this band. Omit on the final, unbounded band. */
  lastUnit?: number;
  /** The per-unit price charged within this band. */
  unitPrice: Price;
}

/** A tiered schedule of price bands. */
export interface TieredSchedule {
  /**
   * `GRADUATED` prices each band's units at that band's rate and sums them;
   * `VOLUME` prices every charged unit at the rate of the band the total
   * reached.
   */
  semantics: "GRADUATED" | "VOLUME";
  /** The ordered price bands, from lowest units to highest (1-50). */
  tiers: TierBand[];
}

/** A flat grant: a free allowance plus an optional overage policy. */
export interface FlatQuota {
  /** The free allowance included with the plan for the metric. */
  includedQuantity: number;
  /**
   * How usage beyond the allowance is handled: throttled, charged at
   * `overagePrice`, or charged by `tieredOverage`.
   */
  overagePolicy?: "NO_OVERAGE_THROTTLE" | "APPLY_FIXED_OVERAGE" | "APPLY_TIERED_OVERAGE";
  /** The per-unit price beyond the allowance under `APPLY_FIXED_OVERAGE`. */
  overagePrice?: Price;
  /** The schedule beyond the allowance under `APPLY_TIERED_OVERAGE`. */
  tieredOverage?: TieredSchedule;
  /**
   * Usage at which entitlement checks for the metric are denied, per billing
   * period, counting the allowance. Allowed only on a grant that charges past
   * its allowance. Omit for no cap.
   */
  maxQuantity?: number;
}

/** A grant priced by a tier ladder from the first charged unit. */
export interface TieredQuota {
  /** The free allowance included with the plan for the metric. May be 0. */
  includedQuantity: number;
  /** The tiered price schedule applied to charged usage. */
  tieredPrice: TieredSchedule;
  /**
   * Usage at which entitlement checks for the metric are denied, per billing
   * period, counting the allowance. Omit for no cap.
   */
  maxQuantity?: number;
}

/** How one metric is priced on a plan: exactly one of `flat` or `tiered`. */
export type PlanQuota =
  | {
      /** The ID of the metric the quota prices. */
      metricId: string;
      /** A flat grant: a free allowance plus an optional overage policy. */
      flat: FlatQuota;
      tiered?: undefined;
    }
  | {
      /** The ID of the metric the quota prices. */
      metricId: string;
      flat?: undefined;
      /** A grant priced by a tier ladder. */
      tiered: TieredQuota;
    };

export interface PlanProps {
  /**
   * The ID of the app the plan belongs to. Changing it replaces the plan.
   */
  appId: string;
  /**
   * Display name of the plan (1-128 characters). If omitted, a unique name is
   * generated from the app, stage, and logical ID.
   */
  name?: string;
  /**
   * A description of the plan (up to 1024 characters).
   */
  description?: string;
  /**
   * How often the plan bills.
   */
  billingCycle: "MONTHLY" | "ANNUAL" | "ONE_TIME";
  /**
   * The recurring subscription price charged each billing cycle. An amount of
   * `"0"` makes the plan free.
   */
  subscriptionPrice: Price;
  /**
   * The usage quotas included with the plan, one per metric (up to 100).
   * Overage past the included usage is billed without a spend cap unless the
   * quota sets `maxQuantity`.
   */
  includedQuotas?: PlanQuota[];
  /**
   * The product tax code for the plan's price, `taas_` followed by 8 digits:
   * `taas_01010001` for SaaS sold to businesses, `taas_01010002` for SaaS for
   * personal use.
   * @default "taas_01010002"
   */
  taxCode?: string;
  /**
   * How the plan reacts to a failed recurring payment. Each member falls back
   * to the service-wide default when omitted.
   */
  paymentFailurePolicy?: {
    /** Total payment attempts, including the first, before the failure is final. */
    retryAttempts?: number;
    /** The number of days over which to retry a failed payment. */
    retryWindowDays?: number;
    /** The plan to move the subscriber to once the attempts are exhausted. */
    downgradeToPlanId?: string;
  };
  /**
   * Tags to apply to the plan. Merged with internal Alchemy tags.
   */
  tags?: Record<string, string>;
}

export interface Plan extends Resource<
  "AWS.AppMonetization.Plan",
  PlanProps,
  {
    /** The ID of the app the plan belongs to. */
    appId: string;
    /** The service-generated identifier of the plan, unique within the app. */
    planId: string;
    /** The ARN of the plan. */
    planArn: string;
    /** The display name of the plan. */
    planName: string;
  },
  never,
  Providers
> {}

/**
 * A pricing plan of an AWS App Monetization app. A plan bundles a
 * subscription price and billing cycle with the usage quotas it includes for
 * each {@link Metric}.
 *
 * A plan is authored on the app's draft offering, which the app's sandbox
 * runs. Until the draft is published the plan updates in place. Publishing
 * freezes every field, so changing a published plan replaces it: the old one
 * is archived, which leaves its existing subscriptions untouched, and a new
 * one is created.
 *
 * Declare an `Offering` to put the app's plans on sale. Removing a plan that
 * is on sale archives it and publishes the draft, so it can no longer be
 * subscribed to. An app's offering holds at most one free plan.
 *
 * ### Creating a Plan
 * **Example:** Free plan
 * ```typescript
 * import * as AppMonetization from "@alchemy.run/aws/AppMonetization";
 *
 * const app = yield* AppMonetization.App("Riddles");
 *
 * const free = yield* AppMonetization.Plan("Free", {
 *   appId: app.appId,
 *   billingCycle: "MONTHLY",
 *   subscriptionPrice: { currencyCode: "USD", amount: "0" },
 * });
 * ```
 *
 * ### Including usage
 * **Example:** An allowance that throttles when used up
 * ```typescript
 * const solved = yield* AppMonetization.Metric("RiddlesSolved", {
 *   appId: app.appId,
 *   eventType: "riddle.solved",
 *   unitName: "riddles",
 *   function: "COUNT",
 * });
 *
 * const free = yield* AppMonetization.Plan("Free", {
 *   appId: app.appId,
 *   billingCycle: "MONTHLY",
 *   subscriptionPrice: { currencyCode: "USD", amount: "0" },
 *   includedQuotas: [
 *     {
 *       metricId: solved.metricId,
 *       flat: { includedQuantity: 10, overagePolicy: "NO_OVERAGE_THROTTLE" },
 *     },
 *   ],
 * });
 * ```
 *
 * **Example:** An allowance with a fixed overage price
 * ```typescript
 * const pro = yield* AppMonetization.Plan("Pro", {
 *   appId: app.appId,
 *   name: "Pro",
 *   description: "For people who solve riddles every day",
 *   billingCycle: "MONTHLY",
 *   subscriptionPrice: { currencyCode: "USD", amount: "9.99" },
 *   includedQuotas: [
 *     {
 *       metricId: solved.metricId,
 *       flat: {
 *         includedQuantity: 500,
 *         overagePolicy: "APPLY_FIXED_OVERAGE",
 *         overagePrice: { currencyCode: "USD", amount: "0.02" },
 *       },
 *     },
 *   ],
 * });
 * ```
 *
 * @resource
 */
export const Plan = Resource<Plan>("AWS.AppMonetization.Plan");

/**
 * Raised when the App Monetization API returns a plan without the fields
 * required to build the resource attributes.
 */
export class PlanIncomplete extends Data.TaggedError("AppMonetizationPlanIncomplete")<{
  message: string;
}> {}

/** The wire definition a plan's props describe. */
const definitionOf = (props: PlanProps, name: string): appmonetization.PlanDefinition => ({
  name,
  description: props.description,
  billingCycle: props.billingCycle,
  subscriptionPrice: props.subscriptionPrice,
  includedQuotas:
    props.includedQuotas === undefined || props.includedQuotas.length === 0
      ? undefined
      : Object.fromEntries(
          props.includedQuotas.map((quota): [string, appmonetization.AppQuotaConfig] => [
            quota.metricId,
            quota.flat !== undefined ? { flat: quota.flat } : { tiered: quota.tiered },
          ]),
        ),
  taxCode: props.taxCode,
  paymentFailurePolicy: props.paymentFailurePolicy,
});

export const PlanProvider = () =>
  Provider.effect(
    Plan,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (id: string, props: { name?: string }) {
        // The API model allows 256 characters, but the offering's validation
        // refuses a plan name over 128 (`APP_PLAN_NAME_TOO_LONG`).
        return props.name ?? (yield* createPhysicalName({ id, maxLength: 128 }));
      });

      /** The plan as the draft holds it; undefined once archived. */
      const observe = (appId: string, planId: string) =>
        appmonetization.getPlan({ appId, planId, scope: "live", stage: "DRAFT" }).pipe(
          Effect.map((response) => response.plan),
          Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
        );

      /** Whether the published offering holds the plan, which freezes it. */
      const isPublished = (appId: string, planId: string) =>
        appmonetization.getPlan({ appId, planId, scope: "live", stage: "PUBLISHED" }).pipe(
          Effect.as(true),
          Effect.catchTag("ResourceNotFoundException", () => Effect.succeed(false)),
        );

      /** The first draft plan of the app with this display name. */
      const findByName = (appId: string, name: string) =>
        appmonetization.listPlans.items({ appId, scope: "live", stage: "DRAFT" }).pipe(
          Stream.filter((plan) => plan.definition.name === name),
          Stream.runHead,
          Effect.map(Option.getOrUndefined),
          Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
        );

      // The old plan is archived before its replacement is created: an app's
      // draft holds at most one free plan and no two plans of one name, so
      // the two generations can't sit in it together.
      const replacement = { action: "replace", deleteFirst: true } as const;

      const toAttrs = Effect.fn(function* (plan: appmonetization.Plan) {
        if (plan.arn === undefined) {
          return yield* new PlanIncomplete({
            message: `plan '${plan.planId}' was returned without an ARN`,
          });
        }
        return {
          appId: plan.appId,
          planId: plan.planId,
          planArn: plan.arn,
          planName: plan.definition.name,
        };
      });

      return Plan.Provider.of({
        stables: ["appId", "planId", "planArn"],

        // Plans have no account-wide listing: enumerate each app's draft.
        list: Effect.fn(function* () {
          const perApp = yield* Effect.forEach(
            yield* listAppIds,
            (appId) =>
              appmonetization.listPlans.items({ appId, scope: "live", stage: "DRAFT" }).pipe(
                Stream.runCollect,
                Effect.map((chunk) => Array.from(chunk)),
                Effect.catchTag("ResourceNotFoundException", () => Effect.succeed([])),
              ),
            { concurrency: 4 },
          );
          return perApp.flat().flatMap((plan) =>
            plan.arn === undefined
              ? []
              : [
                  {
                    appId: plan.appId,
                    planId: plan.planId,
                    planArn: plan.arn,
                    planName: plan.definition.name,
                  },
                ],
          );
        }, inAppMonetizationRegion),

        read: Effect.fn(function* ({ id, olds, output }) {
          const plan =
            output !== undefined
              ? yield* observe(output.appId, output.planId)
              : olds !== undefined
                ? yield* findByName(olds.appId, yield* createName(id, olds))
                : undefined;
          if (plan === undefined) return undefined;
          const attrs = yield* toAttrs(plan);
          const tags = yield* observeTags(attrs.planArn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }, inAppMonetizationRegion),

        diff: Effect.fn(function* ({ id, news, olds, output }) {
          if (olds === undefined || output === undefined) return undefined;
          // Publishing freezes every field of a plan: a change to one is made
          // by archiving the plan and creating another. A prop that is still
          // unresolved is the id of a metric being created or replaced, which
          // changes the plan's quotas.
          if (!isResolved(news)) {
            return (yield* isPublished(output.appId, output.planId)) ? replacement : undefined;
          }
          if (olds.appId !== news.appId) {
            return replacement;
          }
          const changed =
            canonical(definitionOf(olds, yield* createName(id, olds))) !==
            canonical(definitionOf(news, yield* createName(id, news)));
          if (changed && (yield* isPublished(output.appId, output.planId))) {
            return replacement;
          }
          // fall through: a draft plan updates in place
        }, inAppMonetizationRegion),

        reconcile: Effect.fn(function* ({ id, news, olds, output, session }) {
          const name = news.name ?? output?.planName ?? (yield* createName(id, news));
          const internalTags = yield* createInternalTags(id);
          const desiredTags = { ...news.tags, ...internalTags };
          const desired = definitionOf(news, name);

          // 1. Observe — the cached id first, then the display name, so a run
          //    that lost its state finds the plan it already created.
          let plan = output === undefined ? undefined : yield* observe(news.appId, output.planId);
          if (plan === undefined) {
            plan = yield* findByName(news.appId, name);
          }

          // 2. Ensure — create if missing.
          if (plan === undefined) {
            const created = yield* retryRevisionConflict(
              appmonetization.createPlan({
                appId: news.appId,
                definition: desired,
                tags: desiredTags,
              }),
            );
            plan = created.plan;
          }
          const attrs = yield* toAttrs(plan);

          // 3. Sync the definition, which UpdatePlan replaces as a whole. The
          //    observed draft decides; `olds` only catches a member the user
          //    removed, which the draft still holds.
          const drifted =
            !isSubsetOf(desired, plan.definition) ||
            (olds !== undefined && canonical(definitionOf(olds, name)) !== canonical(desired));
          if (drifted) {
            const updated = yield* retryRevisionConflict(
              appmonetization.updatePlan({
                appId: attrs.appId,
                planId: attrs.planId,
                definition: desired,
              }),
            );
            plan = updated.plan;
          }

          // 4. Sync tags against the observed cloud tags.
          yield* syncTags(attrs.planArn, desiredTags);

          yield* session.note(attrs.planId);
          return { ...attrs, planName: plan.definition.name };
        }, inAppMonetizationRegion),

        delete: Effect.fn(function* ({ output }) {
          // Archiving is the only removal: it takes the plan out of the
          // draft. Already archived, or its app is gone, is success.
          yield* appmonetization.archivePlan({ appId: output.appId, planId: output.planId }).pipe(
            retryRevisionConflict,
            Effect.catchTag("ResourceNotFoundException", () => Effect.void),
          );
          // A plan on sale stays on sale until the draft is published.
          yield* publishRemoval(output.appId, isPublished(output.appId, output.planId));
        }, inAppMonetizationRegion),
      });
    }),
  );
