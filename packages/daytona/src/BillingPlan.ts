import * as billing from "@distilled.cloud/daytona/v2/billing";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import {
  movesOrganization,
  organizationIdFor,
  withControlPlaneAuth,
  type OrganizationRef,
} from "./internal/Context.ts";
import { parentPending } from "./internal/Pending.ts";
import type { Ref } from "./internal/Ref.ts";
import type { Providers } from "./Providers.ts";

export type BillingPlanName = billing.PlanName;

export interface BillingPlanProps {
  /** Organization to configure. Defaults to the credentials' org. Changing replaces. */
  organization?: Ref<OrganizationRef>;
  /** The plan: `"starter"` or `"team"` (`"enterprise"` is arranged with sales). Updated in place. */
  plan: BillingPlanName;
}

export interface BillingPlanAttributes {
  /** Organization ID. */
  orgId: string;
  /** The plan in effect now. */
  plan: BillingPlanName;
  /** A plan change Daytona scheduled for the end of the period, if any. */
  pendingPlan: BillingPlanName | undefined;
  /** When the pending change takes effect. */
  pendingAt: string | undefined;
  /** The recurring plan fee, in cents. */
  feeCents: number;
  /** The monthly credit the plan includes, in cents. */
  monthlyCreditCents: number;
  /** Entitlement keys the plan includes. */
  entitlements: string[];
}

export type BillingPlan = Resource<
  "Daytona.Billing.BillingPlan",
  BillingPlanProps,
  BillingPlanAttributes,
  never,
  Providers
>;

/**
 * The organization's Daytona plan. An upgrade takes effect at once; a
 * downgrade is scheduled for the end of the billing period and shows up as
 * `pendingPlan` until then.
 *
 * :::caution[Changing the plan changes what you pay]
 * An upgrade charges the plan fee to the organization's payment method.
 * Destroying the resource leaves the plan as it is. Changing it needs a
 * signed-in Daytona session as a member who may manage billing, and a
 * self-serve plan (`"enterprise"` fails with `PlanRequiresSales`).
 * :::
 *
 * ### Choosing a Plan
 * **Example:** Put the organization on the Team plan
 * ```typescript
 * export const Plan = Daytona.BillingPlan("Plan", { plan: "team" });
 * ```
 *
 * @resource
 * @product Billing
 */
export const BillingPlan = Resource<BillingPlan>("Daytona.Billing.BillingPlan");

const cpAuth = withControlPlaneAuth("Daytona.Billing.BillingPlan");

const toAttributes = (orgId: string, p: billing.BillingPlan): BillingPlanAttributes => ({
  orgId,
  plan: p.plan,
  pendingPlan: p.pending?.plan ?? undefined,
  pendingAt: p.pending?.effective_at ?? undefined,
  feeCents: p.fee_cents,
  monthlyCreditCents: p.monthly_credit_cents,
  entitlements: [...p.entitlements],
});

/** The plan the organization will be on once any scheduled change lands. */
const targetPlan = (p: billing.BillingPlan) => p.pending?.plan ?? p.plan;

export const BillingPlanProvider = () =>
  Provider.effect(
    BillingPlan,
    Effect.succeed({
      stables: ["orgId"],
      nuke: { skip: true },
      diff: Effect.fn(function* ({ news, output }) {
        if (output === undefined) return undefined;
        const props = news as BillingPlanProps;
        if (parentPending(props.organization)) return { action: "replace" } as const;
        if (!isResolved(news)) return undefined;
        if (yield* movesOrganization(news.organization, output)) {
          return { action: "replace" } as const;
        }
      }),
      read: Effect.fn(function* ({ olds, output }) {
        const orgId = output?.orgId ?? (yield* organizationIdFor(olds?.organization));
        return toAttributes(orgId, yield* cpAuth(billing.getPlan({ org_id: orgId })));
      }),
      reconcile: Effect.fn(function* ({ news }) {
        const orgId = yield* organizationIdFor(news.organization);
        const observed = yield* cpAuth(billing.getPlan({ org_id: orgId }));
        // Already on the plan, or already scheduled to move to it: nothing to change.
        if (targetPlan(observed) === news.plan) return toAttributes(orgId, observed);
        const changed = yield* cpAuth(billing.setPlan({ org_id: orgId, plan: news.plan }));
        return toAttributes(orgId, changed);
      }),
      // The plan is the organization's, not the stack's: leave it as it is.
      delete: () => Effect.void,
    }),
  );
