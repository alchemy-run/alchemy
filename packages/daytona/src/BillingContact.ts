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

export interface BillingContactProps {
  /** Organization to configure. Defaults to the credentials' org. Changing replaces. */
  organization?: Ref<OrganizationRef>;
  /** The email Daytona sends invoices and billing notices to. Updated in place. */
  email: string;
}

export interface BillingContactAttributes {
  /** Organization ID. */
  orgId: string;
  /** The configured billing email. */
  email: string | undefined;
  /** The email billing notices actually go to (the owner's when none is set). */
  effectiveEmail: string | undefined;
  /** The billing email before this resource set it, restored on destroy. */
  previousEmail: string | undefined;
}

export type BillingContact = Resource<
  "Daytona.Billing.BillingContact",
  BillingContactProps,
  BillingContactAttributes,
  never,
  Providers
>;

/**
 * The email an organization's invoices and billing notices go to. An
 * organization has one; this resource sets it and, on destroy, puts back the
 * email it found.
 *
 * Billing settings need a signed-in Daytona session
 * (`alchemy profile edit --add Daytona`, then **Sign in**) as a member who
 * may manage billing.
 *
 * ### Setting the Billing Email
 * **Example:** Send invoices to the finance inbox
 * ```typescript
 * export const Billing = Daytona.BillingContact("Billing", {
 *   email: "billing@acme.dev",
 * });
 * ```
 *
 * @resource
 * @product Billing
 */
export const BillingContact = Resource<BillingContact>("Daytona.Billing.BillingContact");

const cpAuth = withControlPlaneAuth("Daytona.Billing.BillingContact");

export const BillingContactProvider = () =>
  Provider.effect(
    BillingContact,
    Effect.succeed({
      stables: ["orgId", "previousEmail"],
      nuke: { skip: true },
      diff: Effect.fn(function* ({ news, output }) {
        if (output === undefined) return undefined;
        const props = news as BillingContactProps;
        if (parentPending(props.organization)) return { action: "replace" } as const;
        if (!isResolved(news)) return undefined;
        if (yield* movesOrganization(news.organization, output)) {
          return { action: "replace" } as const;
        }
      }),
      read: Effect.fn(function* ({ olds, output }) {
        const orgId = output?.orgId ?? (yield* organizationIdFor(olds?.organization));
        const contact = yield* cpAuth(billing.getBillingContact({ org_id: orgId }));
        return {
          orgId,
          email: contact.email ?? undefined,
          effectiveEmail: contact.effective_email ?? undefined,
          previousEmail: output?.previousEmail,
        };
      }),
      reconcile: Effect.fn(function* ({ news, output }) {
        const orgId = yield* organizationIdFor(news.organization);
        // Observe the email in place: the first deploy records it to restore.
        const observed = yield* cpAuth(billing.getBillingContact({ org_id: orgId }));
        const previousEmail =
          output !== undefined && output.orgId === orgId
            ? output.previousEmail
            : (observed.email ?? undefined);
        const contact =
          observed.email === news.email
            ? observed
            : yield* cpAuth(billing.setBillingContact({ org_id: orgId, email: news.email }));
        return {
          orgId,
          email: contact.email ?? undefined,
          effectiveEmail: contact.effective_email ?? undefined,
          previousEmail,
        };
      }),
      delete: Effect.fn(function* ({ output }) {
        // `null` restores Daytona's default (the owner's email).
        yield* cpAuth(
          billing.setBillingContact({ org_id: output.orgId, email: output.previousEmail ?? null }),
        );
      }),
    }),
  );
