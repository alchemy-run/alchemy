import * as Daytona from "@alchemy.run/daytona";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as billing from "@distilled.cloud/daytona/v2/billing";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: Daytona.providers() });
const cp = Daytona.withControlPlaneAuth("Daytona.Billing.test");

// Billing settings need a signed-in session as a member who may manage
// billing: sign the profile in with `alchemy profile edit --add Daytona`.

test.provider(
  "a billing plan already in effect deploys without changing it, and stays on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      // The organization the credentials act in, then the plan it is on,
      // declared as is.
      const org = yield* stack.deploy(Daytona.Webhooks("Hooks"));
      const before = yield* cp(billing.getPlan({ org_id: org.orgId }));
      const planned = yield* stack.deploy(
        Daytona.BillingPlan("Plan", { plan: before.pending?.plan ?? before.plan }),
      );
      expect(planned.orgId).toBe(org.orgId);
      expect(planned.plan).toBe(before.plan);
      expect(Array.isArray(planned.entitlements)).toBe(true);
      yield* stack.destroy();
      expect((yield* cp(billing.getPlan({ org_id: org.orgId }))).plan).toBe(before.plan);
    }),
  { tags: ["provider:daytona", "live"], timeout: 120_000 },
);

test.provider(
  "set the billing email and a low-balance notification, change them in place, restore both on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const program = (email: string, thresholdCents: number) =>
        Effect.gen(function* () {
          const contact = yield* Daytona.BillingContact("Contact", { email });
          const low = yield* Daytona.BalanceNotification("Low", { thresholdCents });
          return { contact, low };
        });
      const slug = stack.stage.toLowerCase().replace(/[^a-z0-9]+/g, "-");
      const email = (n: number) => `alchemy-${slug}-${n}@example.com`;

      const first = yield* stack.deploy(program(email(1), 1234));
      const orgId = first.contact.orgId;
      expect((yield* cp(billing.getBillingContact({ org_id: orgId }))).email).toBe(email(1));
      const notification = yield* cp(billing.getBalanceNotification({ org_id: orgId }));
      expect(notification.enabled).toBe(true);
      expect(notification.threshold_cents).toBe(1234);

      const second = yield* stack.deploy(program(email(2), 2345));
      expect(second.contact.previousEmail).toBe(first.contact.previousEmail);
      expect((yield* cp(billing.getBillingContact({ org_id: orgId }))).email).toBe(email(2));
      expect((yield* cp(billing.getBalanceNotification({ org_id: orgId }))).threshold_cents).toBe(
        2345,
      );

      yield* stack.destroy();
      // Back to what the organization had before the first deploy.
      expect((yield* cp(billing.getBillingContact({ org_id: orgId }))).email ?? undefined).toBe(
        first.contact.previousEmail,
      );
      const restored = yield* cp(billing.getBalanceNotification({ org_id: orgId }));
      expect(restored.enabled ? (restored.threshold_cents ?? undefined) : undefined).toBe(
        first.low.previousThresholdCents,
      );
    }),
  { tags: ["provider:daytona", "live"], timeout: 120_000 },
);

// Automatic top-up charges the organization's payment method whenever its
// balance falls below the threshold. Set DAYTONA_TEST_BILLING_TOPUP=1 on an
// organization with a payment method to run it.
test.provider.skipIf(!process.env.DAYTONA_TEST_BILLING_TOPUP)(
  "turn automatic top-up on, change it in place, and restore it on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const first = yield* stack.deploy(
        Daytona.AutomaticTopUp("TopUp", { thresholdCents: 500, targetCents: 2000 }),
      );
      expect(first.thresholdCents).toBe(500);
      const second = yield* stack.deploy(
        Daytona.AutomaticTopUp("TopUp", { thresholdCents: 600, targetCents: 2500 }),
      );
      expect(second.targetCents).toBe(2500);
      yield* stack.destroy();
      const restored = yield* cp(billing.getAutomaticTopUp({ org_id: first.orgId }));
      expect(restored.enabled ? (restored.threshold_cents ?? undefined) : undefined).toBe(
        first.previous?.thresholdCents,
      );
    }),
  { tags: ["provider:daytona", "live"], timeout: 120_000 },
);

test.provider(
  "the credentials' organization reports its entitlements and feature flags",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const hooks = yield* stack.deploy(Daytona.Webhooks("Hooks"));
      const org = yield* stack.deploy(
        Effect.gen(function* () {
          const found = Daytona.Organization.lookup({ id: hooks.orgId });
          return { entitlements: found.entitlements, featureFlags: found.featureFlags };
        }),
      );
      expect(Array.isArray(org.entitlements)).toBe(true);
      expect(Array.isArray(org.featureFlags)).toBe(true);
      yield* stack.destroy();
    }),
  { tags: ["provider:daytona", "live"], timeout: 120_000 },
);
