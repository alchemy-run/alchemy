import * as appmonetization from "@distilled.cloud/aws/appmonetization";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";
import { canonical, inAppMonetizationRegion, publishDraft } from "./internal.ts";

export interface OfferingProps {
  /**
   * The ID of the app whose draft is published. Changing it replaces the
   * offering.
   */
  appId: string;
  /**
   * The IDs of the plans to put on sale. Publishing promotes the app's whole
   * draft at once, so list every plan of the app: the draft is then published
   * after each of them is created or changed.
   */
  plans: string[];
}

export interface Offering extends Resource<
  "AWS.AppMonetization.Offering",
  OfferingProps,
  {
    /** The ID of the app the offering belongs to. */
    appId: string;
    /** The IDs of the plans on sale. */
    planIds: string[];
    /** The IDs of the metrics the published offering meters. */
    metricIds: string[];
  },
  never,
  Providers
> {}

/**
 * The published offering of an AWS App Monetization app: the plans and
 * metrics its users see and subscribe to.
 *
 * Plans and metrics are authored on the app's draft, which only the sandbox
 * runs. An offering publishes the draft, in one atomic step, whenever it
 * differs from what is on sale. Publishing freezes the plans and metrics it
 * puts on sale: a later change to one replaces it.
 *
 * A free plan can be published right away. A plan with a price is refused
 * with a `ConflictException` until the app owner completes seller payment
 * onboarding for the app in the console.
 *
 * Removing the offering from a stack leaves the app's plans on sale. A plan
 * comes off sale when it is removed, and everything does when the app is.
 *
 * ### Putting plans on sale
 * **Example:** Publish an app's plans
 * ```typescript
 * import * as AppMonetization from "@alchemy.run/aws/AppMonetization";
 *
 * const app = yield* AppMonetization.App("Riddles");
 *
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
 *
 * yield* AppMonetization.Offering("Offering", {
 *   appId: app.appId,
 *   plans: [free.planId],
 * });
 * ```
 *
 * @resource
 */
export const Offering = Resource<Offering>("AWS.AppMonetization.Offering");

/**
 * Raised when a plan the offering lists is not on sale after the draft was
 * published, because the plan is not in the app's draft.
 */
export class OfferingPlanNotPublished extends Data.TaggedError(
  "AppMonetizationOfferingPlanNotPublished",
)<{
  message: string;
  appId: string;
  planId: string;
}> {}

export const OfferingProvider = () =>
  Provider.effect(
    Offering,
    Effect.gen(function* () {
      /** What one stage of the app's offering holds, keyed by id. */
      const observeStage = Effect.fn(function* (appId: string, stage: "DRAFT" | "PUBLISHED") {
        const request = { appId, scope: "live", stage } as const;
        const plans = yield* appmonetization.listPlans.items(request).pipe(Stream.runCollect);
        const metrics = yield* appmonetization.listMetrics.items(request).pipe(Stream.runCollect);
        const prices = yield* appmonetization.listOneTimePrices
          .items(request)
          .pipe(Stream.runCollect);
        return {
          planIds: Array.from(plans, (plan) => plan.planId).sort(),
          metricIds: Array.from(metrics, (metric) => metric.metricId).sort(),
          // Plans and metrics freeze once published, so their ids say it
          // all. A one-time price stays editable, so its definition counts.
          prices: Array.from(
            prices,
            (price) => [price.oneTimePriceId, price.definition] as const,
          ).sort(([a], [b]) => a.localeCompare(b)),
        };
      });

      /** Whether the draft holds anything the published offering doesn't. */
      const hasUnpublishedChanges = Effect.fn(function* (appId: string) {
        const draft = yield* observeStage(appId, "DRAFT");
        const published = yield* observeStage(appId, "PUBLISHED");
        return canonical(draft) !== canonical(published);
      });

      return Offering.Provider.of({
        stables: ["appId"],

        // An offering is the published stage of its app, not a resource of
        // its own to enumerate or tear down.
        list: () => Effect.succeed([]),

        read: Effect.fn(function* ({ olds, output }) {
          const appId = output?.appId ?? olds?.appId;
          if (appId === undefined) return undefined;
          const published = yield* observeStage(appId, "PUBLISHED").pipe(
            Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
          );
          // An app with nothing on sale has no published offering yet.
          if (published === undefined || published.planIds.length === 0) return undefined;
          return { appId, planIds: published.planIds, metricIds: published.metricIds };
        }, inAppMonetizationRegion),

        diff: Effect.fn(function* ({ news, olds, output }) {
          if (!isResolved(news)) return undefined;
          if (olds === undefined || output === undefined) return undefined;
          if (olds.appId !== news.appId) {
            return { action: "replace" } as const;
          }
          // A draft changed since the last publish is what an offering
          // exists to publish, whether or not its own props changed.
          const pending = yield* hasUnpublishedChanges(news.appId).pipe(
            Effect.catchTag("ResourceNotFoundException", () => Effect.succeed(true)),
          );
          if (pending) {
            return { action: "update" } as const;
          }
        }, inAppMonetizationRegion),

        reconcile: Effect.fn(function* ({ news, session }) {
          // Observe both stages, and publish only when they differ.
          if (yield* hasUnpublishedChanges(news.appId)) {
            yield* publishDraft(news.appId);
          }

          const published = yield* observeStage(news.appId, "PUBLISHED");
          for (const planId of news.plans) {
            if (!published.planIds.includes(planId)) {
              return yield* new OfferingPlanNotPublished({
                message: `plan '${planId}' is not in the draft of app '${news.appId}', so publishing the draft did not put it on sale`,
                appId: news.appId,
                planId,
              });
            }
          }

          yield* session.note(`${published.planIds.length} plan(s) on sale`);
          return {
            appId: news.appId,
            planIds: published.planIds,
            metricIds: published.metricIds,
          };
        }, inAppMonetizationRegion),

        // Taking plans off sale is done by removing them, or the app.
        delete: () => Effect.void,
      });
    }),
  );
