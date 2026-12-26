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

export interface BalanceNotificationProps {
  /** Organization to configure. Defaults to the credentials' org. Changing replaces. */
  organization?: Ref<OrganizationRef>;
  /** Email the billing contact when the balance falls below this many cents. Updated in place. */
  thresholdCents: number;
}

export interface BalanceNotificationAttributes {
  /** Organization ID. */
  orgId: string;
  /** The notification threshold, in cents. */
  thresholdCents: number | undefined;
  /** The currency of the threshold (lowercase ISO 4217, such as `usd`). */
  currency: string;
  /** The threshold before this resource set it, restored on destroy; `undefined` when none was set. */
  previousThresholdCents: number | undefined;
}

export type BalanceNotification = Resource<
  "Daytona.Billing.BalanceNotification",
  BalanceNotificationProps,
  BalanceNotificationAttributes,
  never,
  Providers
>;

/**
 * A low-balance email: Daytona notifies the organization's billing contact
 * when its prepaid balance falls below `thresholdCents`. An organization has
 * one; on destroy this resource puts back the threshold it found, or turns
 * the notification off when there was none.
 *
 * Billing settings need a signed-in Daytona session as a member who may
 * manage billing.
 *
 * ### Notifying on a Low Balance
 * **Example:** Email when less than $20 is left
 * ```typescript
 * export const LowBalance = Daytona.BalanceNotification("LowBalance", {
 *   thresholdCents: 2000,
 * });
 * ```
 *
 * @resource
 * @product Billing
 */
export const BalanceNotification = Resource<BalanceNotification>(
  "Daytona.Billing.BalanceNotification",
);

const cpAuth = withControlPlaneAuth("Daytona.Billing.BalanceNotification");

const toAttributes = (
  orgId: string,
  n: billing.BalanceNotification,
  previousThresholdCents: number | undefined,
): BalanceNotificationAttributes => ({
  orgId,
  thresholdCents: n.enabled ? (n.threshold_cents ?? undefined) : undefined,
  currency: n.currency,
  previousThresholdCents,
});

export const BalanceNotificationProvider = () =>
  Provider.effect(
    BalanceNotification,
    Effect.succeed({
      stables: ["orgId", "previousThresholdCents"],
      nuke: { skip: true },
      diff: Effect.fn(function* ({ news, output }) {
        if (output === undefined) return undefined;
        const props = news as BalanceNotificationProps;
        if (parentPending(props.organization)) return { action: "replace" } as const;
        if (!isResolved(news)) return undefined;
        if (yield* movesOrganization(news.organization, output)) {
          return { action: "replace" } as const;
        }
      }),
      read: Effect.fn(function* ({ olds, output }) {
        const orgId = output?.orgId ?? (yield* organizationIdFor(olds?.organization));
        const current = yield* cpAuth(billing.getBalanceNotification({ org_id: orgId }));
        return toAttributes(orgId, current, output?.previousThresholdCents);
      }),
      reconcile: Effect.fn(function* ({ news, output }) {
        const orgId = yield* organizationIdFor(news.organization);
        const observed = yield* cpAuth(billing.getBalanceNotification({ org_id: orgId }));
        const previousThresholdCents =
          output !== undefined && output.orgId === orgId
            ? output.previousThresholdCents
            : observed.enabled
              ? (observed.threshold_cents ?? undefined)
              : undefined;
        const current =
          observed.enabled && observed.threshold_cents === news.thresholdCents
            ? observed
            : yield* cpAuth(
                billing.setBalanceNotification({
                  org_id: orgId,
                  threshold_cents: news.thresholdCents,
                }),
              );
        return toAttributes(orgId, current, previousThresholdCents);
      }),
      delete: Effect.fn(function* ({ output }) {
        if (output.previousThresholdCents !== undefined) {
          yield* cpAuth(
            billing.setBalanceNotification({
              org_id: output.orgId,
              threshold_cents: output.previousThresholdCents,
            }),
          );
          return;
        }
        yield* cpAuth(
          billing
            .deleteBalanceNotification({ org_id: output.orgId })
            .pipe(Effect.catchTag("NotFound", () => Effect.void)),
        );
      }),
    }),
  );
