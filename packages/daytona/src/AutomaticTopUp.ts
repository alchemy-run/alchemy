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

export interface AutomaticTopUpProps {
  /** Organization to configure. Defaults to the credentials' org. Changing replaces. */
  organization?: Ref<OrganizationRef>;
  /** Top up when the prepaid balance falls below this many cents. Updated in place. */
  thresholdCents: number;
  /** Top up to this balance, in cents (above `thresholdCents`). Updated in place. */
  targetCents: number;
}

export interface AutomaticTopUpAttributes {
  /** Organization ID. */
  orgId: string;
  /** The balance, in cents, that triggers a top-up. */
  thresholdCents: number | undefined;
  /** The balance, in cents, a top-up brings it to. */
  targetCents: number | undefined;
  /** The currency of both (lowercase ISO 4217, such as `usd`). */
  currency: string;
  /** The settings before this resource set them, restored on destroy; `undefined` when top-up was off. */
  previous: { thresholdCents: number; targetCents: number } | undefined;
}

export type AutomaticTopUp = Resource<
  "Daytona.Billing.AutomaticTopUp",
  AutomaticTopUpProps,
  AutomaticTopUpAttributes,
  never,
  Providers
>;

/**
 * Automatic top-up: when the organization's prepaid balance falls below
 * `thresholdCents`, Daytona charges its payment method to bring the balance
 * back to `targetCents`. An organization has one setting; on destroy this
 * resource puts back the setting it found, or turns top-up off when it was
 * off.
 *
 * :::caution[This charges the payment method]
 * Each top-up is a real charge. It needs a payment method on the
 * organization, and a signed-in Daytona session as a member who may manage
 * billing.
 * :::
 *
 * ### Keeping the Balance Topped Up
 * **Example:** Refill to $100 whenever it drops under $25
 * ```typescript
 * export const TopUp = Daytona.AutomaticTopUp("TopUp", {
 *   thresholdCents: 2500,
 *   targetCents: 10000,
 * });
 * ```
 *
 * @resource
 * @product Billing
 */
export const AutomaticTopUp = Resource<AutomaticTopUp>("Daytona.Billing.AutomaticTopUp");

const cpAuth = withControlPlaneAuth("Daytona.Billing.AutomaticTopUp");

const settingsOf = (t: billing.AutomaticTopUp) =>
  t.enabled && t.threshold_cents != null && t.target_cents != null
    ? { thresholdCents: t.threshold_cents, targetCents: t.target_cents }
    : undefined;

const toAttributes = (
  orgId: string,
  t: billing.AutomaticTopUp,
  previous: AutomaticTopUpAttributes["previous"],
): AutomaticTopUpAttributes => ({
  orgId,
  thresholdCents: settingsOf(t)?.thresholdCents,
  targetCents: settingsOf(t)?.targetCents,
  currency: t.currency,
  previous,
});

export const AutomaticTopUpProvider = () =>
  Provider.effect(
    AutomaticTopUp,
    Effect.succeed({
      stables: ["orgId", "previous"],
      nuke: { skip: true },
      diff: Effect.fn(function* ({ news, output }) {
        if (output === undefined) return undefined;
        const props = news as AutomaticTopUpProps;
        if (parentPending(props.organization)) return { action: "replace" } as const;
        if (!isResolved(news)) return undefined;
        if (yield* movesOrganization(news.organization, output)) {
          return { action: "replace" } as const;
        }
      }),
      read: Effect.fn(function* ({ olds, output }) {
        const orgId = output?.orgId ?? (yield* organizationIdFor(olds?.organization));
        const current = yield* cpAuth(billing.getAutomaticTopUp({ org_id: orgId }));
        return toAttributes(orgId, current, output?.previous);
      }),
      reconcile: Effect.fn(function* ({ news, output }) {
        const orgId = yield* organizationIdFor(news.organization);
        const observed = yield* cpAuth(billing.getAutomaticTopUp({ org_id: orgId }));
        const previous =
          output !== undefined && output.orgId === orgId ? output.previous : settingsOf(observed);
        const now = settingsOf(observed);
        const current =
          now?.thresholdCents === news.thresholdCents && now.targetCents === news.targetCents
            ? observed
            : yield* cpAuth(
                billing.setAutomaticTopUp({
                  org_id: orgId,
                  threshold_cents: news.thresholdCents,
                  target_cents: news.targetCents,
                }),
              );
        return toAttributes(orgId, current, previous);
      }),
      delete: Effect.fn(function* ({ output }) {
        if (output.previous !== undefined) {
          yield* cpAuth(
            billing.setAutomaticTopUp({
              org_id: output.orgId,
              threshold_cents: output.previous.thresholdCents,
              target_cents: output.previous.targetCents,
            }),
          );
          return;
        }
        yield* cpAuth(
          billing
            .deleteAutomaticTopUp({ org_id: output.orgId })
            .pipe(Effect.catchTag("NotFound", () => Effect.void)),
        );
      }),
    }),
  );
