import * as AWS from "@alchemy.run/aws";
import { App, Metric, Offering, Plan } from "@alchemy.run/aws/AppMonetization";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as appmonetization from "@distilled.cloud/aws/appmonetization";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { assertAppDeleted, pin, tags } from "./testing.ts";

const { test } = Test.make({ providers: AWS.providers() });

const usd = (amount: string) => ({ currencyCode: "USD", amount });

/** The ids of the plans in one stage of the app's offering. */
const planIds = (appId: string, stage: "DRAFT" | "PUBLISHED") =>
  pin(
    appmonetization.listPlans.items({ appId, scope: "live", stage }).pipe(Stream.runCollect),
  ).pipe(Effect.map((plans) => Array.from(plans, (plan) => plan.planId).sort()));

const getPlan = (appId: string, planId: string, stage: "DRAFT" | "PUBLISHED") =>
  pin(appmonetization.getPlan({ appId, planId, scope: "live", stage })).pipe(
    Effect.map((response) => response.plan),
    Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
  );

const getMetric = (appId: string, metricId: string, stage: "DRAFT" | "PUBLISHED") =>
  pin(appmonetization.getMetric({ appId, metricId, scope: "live", stage })).pipe(
    Effect.map((response) => response.metric),
    Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
  );

/** An app with a metric and the plans that grant it; `publish` puts them on sale. */
const program = (options: {
  unitName?: string;
  freeAllowance: number;
  freeDescription?: string;
  pro: boolean;
  publish: boolean;
}) =>
  Effect.gen(function* () {
    const app = yield* App("Riddles");
    const solved = yield* Metric("Solved", {
      appId: app.appId,
      eventType: "riddle.solved",
      unitName: options.unitName ?? "riddles",
      function: "COUNT",
    });
    const free = yield* Plan("Free", {
      appId: app.appId,
      description: options.freeDescription,
      billingCycle: "MONTHLY",
      subscriptionPrice: usd("0"),
      includedQuotas: [
        {
          metricId: solved.metricId,
          flat: {
            includedQuantity: options.freeAllowance,
            overagePolicy: "NO_OVERAGE_THROTTLE",
          },
        },
      ],
    });
    const pro = options.pro
      ? yield* Plan("Pro", {
          appId: app.appId,
          billingCycle: "MONTHLY",
          subscriptionPrice: usd("9.99"),
          includedQuotas: [
            {
              metricId: solved.metricId,
              flat: {
                includedQuantity: 500,
                overagePolicy: "APPLY_FIXED_OVERAGE",
                overagePrice: usd("0.02"),
              },
            },
          ],
        })
      : undefined;
    const offering = options.publish
      ? yield* Offering("Offering", {
          appId: app.appId,
          plans: pro === undefined ? [free.planId] : [free.planId, pro.planId],
        })
      : undefined;
    return { app, solved, free, pro, offering };
  });

test.provider(
  "draft metrics and plans update in place",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const draft = { freeAllowance: 3, pro: true, publish: false };
      const first = yield* stack.deploy(program(draft));
      const appId = first.app.appId;
      const proId = first.pro!.planId;
      expect(first.solved.metricArn).toBe(`${first.app.appArn}/metrics/${first.solved.metricId}`);
      expect(first.free.planArn).toBe(`${first.app.appArn}/plans/${first.free.planId}`);

      // Out-of-band: all three are on the draft, and nothing is on sale.
      const metric = yield* getMetric(appId, first.solved.metricId, "DRAFT");
      expect(metric?.eventType).toBe("riddle.solved");
      expect(metric?.unitName).toBe("riddles");
      expect(metric?.definition.function).toBe("COUNT");
      const free = yield* getPlan(appId, first.free.planId, "DRAFT");
      expect(free?.definition.subscriptionPrice).toEqual(usd("0"));
      expect(free?.definition.includedQuotas?.[first.solved.metricId]?.flat?.includedQuantity).toBe(
        3,
      );
      const pro = yield* getPlan(appId, proId, "DRAFT");
      expect(pro?.definition.subscriptionPrice).toEqual(usd("9.99"));
      expect(pro?.definition.includedQuotas?.[first.solved.metricId]?.flat?.overagePrice).toEqual(
        usd("0.02"),
      );
      expect(yield* planIds(appId, "PUBLISHED")).toEqual([]);
      const planTags = yield* pin(
        appmonetization.listTagsForResource({ resourceArn: first.free.planArn }),
      );
      expect(planTags.tags["alchemy::id"]).toBe("Free");
      const metricTags = yield* pin(
        appmonetization.listTagsForResource({ resourceArn: first.solved.metricArn }),
      );
      expect(metricTags.tags["alchemy::id"]).toBe("Solved");

      // An unchanged program plans nothing.
      const unchanged = yield* stack.plan(program(draft));
      expect(unchanged.resources.Solved?.action).toBe("noop");
      expect(unchanged.resources.Free?.action).toBe("noop");
      expect(unchanged.resources.Pro?.action).toBe("noop");

      // Drafts are updated in place: same ids, new unit, quota and description.
      const second = yield* stack.deploy(
        program({
          ...draft,
          unitName: "solves",
          freeAllowance: 5,
          freeDescription: "Five riddles a month",
        }),
      );
      expect(second.solved.metricId).toBe(first.solved.metricId);
      expect(second.free.planId).toBe(first.free.planId);
      expect((yield* getMetric(appId, first.solved.metricId, "DRAFT"))?.unitName).toBe("solves");
      const updated = yield* getPlan(appId, first.free.planId, "DRAFT");
      expect(updated?.definition.description).toBe("Five riddles a month");
      expect(
        updated?.definition.includedQuotas?.[first.solved.metricId]?.flat?.includedQuantity,
      ).toBe(5);

      // Dropping the description clears it, and dropping a plan archives it.
      yield* stack.deploy(
        program({ unitName: "solves", freeAllowance: 5, pro: false, publish: false }),
      );
      const cleared = yield* getPlan(appId, first.free.planId, "DRAFT");
      expect(cleared?.definition.description ?? "").toBe("");
      expect(yield* planIds(appId, "DRAFT")).toEqual([first.free.planId]);

      yield* stack.destroy();
      yield* assertAppDeleted(appId);
    }),
  { tags, timeout: 180_000 },
);

// Seller payment onboarding is done by the app's owner in the console and
// registers real payment and tax details, so no test does it. This pins the
// typed refusal a paid plan gets without it.
test.provider(
  "publishing a plan with a price is refused until the seller is onboarded",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { app } = yield* stack.deploy(program({ freeAllowance: 3, pro: true, publish: false }));
      const error = yield* Effect.flip(pin(appmonetization.publishDraft({ appId: app.appId })));
      expect(error._tag).toBe("ConflictException");
      expect(error.message).toContain("seller payment onboarding");
      expect(yield* planIds(app.appId, "PUBLISHED")).toEqual([]);

      yield* stack.destroy();
      yield* assertAppDeleted(app.appId);
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "an offering publishes the draft, and what it publishes is replaced, not updated",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Publish the free plan.
      const first = yield* stack.deploy(program({ freeAllowance: 3, pro: false, publish: true }));
      const appId = first.app.appId;
      expect(first.offering?.planIds).toEqual([first.free.planId]);
      expect(first.offering?.metricIds).toEqual([first.solved.metricId]);
      expect(yield* planIds(appId, "PUBLISHED")).toEqual([first.free.planId]);
      expect((yield* getMetric(appId, first.solved.metricId, "PUBLISHED"))?.metricId).toBe(
        first.solved.metricId,
      );

      // Nothing changed since the publish: nothing to do.
      const unchanged = yield* stack.plan(program({ freeAllowance: 3, pro: false, publish: true }));
      expect(unchanged.resources.Solved?.action).toBe("noop");
      expect(unchanged.resources.Free?.action).toBe("noop");
      expect(unchanged.resources.Offering?.action).toBe("noop");

      // A published plan is frozen, so a change to it plans a replacement.
      const changed = yield* stack.plan(program({ freeAllowance: 5, pro: false, publish: true }));
      expect(changed.resources.Free?.action).toBe("replace");
      expect(changed.resources.Solved?.action).toBe("noop");

      // Replacing it puts the new plan on sale and takes the old one off.
      const second = yield* stack.deploy(program({ freeAllowance: 5, pro: false, publish: true }));
      expect(second.free.planId).not.toBe(first.free.planId);
      expect(second.solved.metricId).toBe(first.solved.metricId);
      expect(second.offering?.planIds).toEqual([second.free.planId]);
      expect(yield* planIds(appId, "PUBLISHED")).toEqual([second.free.planId]);
      expect(yield* planIds(appId, "DRAFT")).toEqual([second.free.planId]);
      const replaced = yield* getPlan(appId, second.free.planId, "PUBLISHED");
      expect(
        replaced?.definition.includedQuotas?.[first.solved.metricId]?.flat?.includedQuantity,
      ).toBe(5);

      // A published metric is frozen too, and can't be swapped: the plan says so.
      const frozen = yield* Effect.flip(
        stack.plan(program({ unitName: "solves", freeAllowance: 5, pro: false, publish: true })),
      );
      expect(frozen).toMatchObject({
        _tag: "AppMonetizationMetricPublished",
        metricId: first.solved.metricId,
      });

      // Destroy takes everything off sale, which is what lets the app go.
      yield* stack.destroy();
      yield* assertAppDeleted(appId);
    }),
  { tags, timeout: 240_000 },
);
