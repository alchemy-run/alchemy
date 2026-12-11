import * as Polar from "@alchemy.run/polar";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { productsGet } from "@distilled.cloud/polar";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import { polarSandbox } from "./limit.ts";

const { test } = Test.make({ providers: Polar.providers() });

const tags = ["provider:polar", "provider:polar:product", "live"];

const isGone = (id: string) =>
  productsGet({ id }).pipe(
    Effect.map((product) => product.is_archived),
    Effect.catchTag("NotFound", () => Effect.succeed(true)),
  );

const apiCallsMeter = Polar.Meter("ProductMeter", {
  filter: {
    conjunction: "and",
    clauses: [{ property: "name", operator: "eq", value: "product_api_call" }],
  },
  aggregation: { func: "count" },
});

test.provider(
  "subscription: prices, benefits, and in-place updates",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const v1 = Effect.gen(function* () {
        const sso = yield* Polar.Benefit("ProductSso", {
          type: "feature_flag",
          description: "Alchemy product SSO",
        });
        const pro = yield* Polar.Product("Pro", {
          name: "Alchemy Pro",
          description: "Everything",
          recurringInterval: "month",
          prices: [{ amountType: "fixed", priceAmount: 2000 }],
          benefits: [sso.id],
          metadata: { plan: "pro" },
        });
        return { sso, pro };
      });

      const first = yield* stack.deploy(v1);
      expect(first.pro.isRecurring).toEqual(true);
      expect(first.pro.recurringInterval).toEqual("month");
      expect(first.pro.prices).toHaveLength(1);
      expect(first.pro.prices[0]).toMatchObject({ amountType: "fixed", priceAmount: 2000 });
      expect(first.pro.benefits).toEqual([first.sso.id]);
      const fetched = yield* productsGet({ id: first.pro.id });
      expect(fetched.metadata[Polar.alchemyMetadataKeys.id]).toEqual("Pro");
      expect(fetched.metadata.plan).toEqual("pro");

      const plan = yield* stack.plan(v1);
      expect(plan.resources.Pro?.action).toEqual("noop");

      // Change the fixed price and add a metered price: the old fixed price is
      // archived, the new ones are added, and the benefit is detached.
      const second = yield* stack.deploy(
        Effect.gen(function* () {
          const sso = yield* Polar.Benefit("ProductSso", {
            type: "feature_flag",
            description: "Alchemy product SSO",
          });
          const meter = yield* apiCallsMeter;
          const pro = yield* Polar.Product("Pro", {
            name: "Alchemy Pro+",
            recurringInterval: "month",
            prices: [
              { amountType: "fixed", priceAmount: 2500 },
              { amountType: "metered_unit", meterId: meter.id, unitAmount: "0.5" },
            ],
            visibility: "private",
            trialInterval: "day",
            trialIntervalCount: 7,
          });
          return { sso, meter, pro };
        }),
      );
      expect(second.pro.id).toEqual(first.pro.id);
      const refetched = yield* productsGet({ id: first.pro.id });
      expect(refetched.name).toEqual("Alchemy Pro+");
      expect(refetched.description).toBeNull();
      expect(refetched.visibility).toEqual("private");
      expect(refetched.trial_interval).toEqual("day");
      expect(refetched.trial_interval_count).toEqual(7);
      expect(refetched.benefits).toEqual([]);
      const active = refetched.prices.filter((price) => !price.is_archived);
      expect(active.map((price) => price.amount_type).sort()).toEqual(["fixed", "metered_unit"]);
      expect(active.find((price) => price.amount_type === "fixed")).toMatchObject({
        price_amount: 2500,
      });
      expect(active.find((price) => price.amount_type === "metered_unit")).toMatchObject({
        meter_id: second.meter.id,
      });

      const provider = yield* Provider.findProvider(Polar.Product);
      expect((yield* provider.list()).map((product) => product.id)).toContain(first.pro.id);

      yield* stack.destroy();
      expect(yield* isGone(first.pro.id)).toEqual(true);
    }),
  { tags, timeout: 180_000, exclusive: polarSandbox },
);

test.provider(
  "changing the interval replaces the product",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const monthly = yield* stack.deploy(
        Polar.Product("Interval", {
          recurringInterval: "month",
          prices: [{ amountType: "fixed", priceAmount: 1000 }],
        }),
      );
      const yearly = yield* stack.deploy(
        Polar.Product("Interval", {
          recurringInterval: "year",
          prices: [{ amountType: "fixed", priceAmount: 10000 }],
        }),
      );
      expect(yearly.id).not.toEqual(monthly.id);
      expect(yearly.recurringInterval).toEqual("year");
      expect(yield* isGone(monthly.id)).toEqual(true);

      yield* stack.destroy();
      expect(yield* isGone(yearly.id)).toEqual(true);
    }),
  { tags, timeout: 120_000, exclusive: polarSandbox },
);

test.provider(
  "one-time products with custom and seat-based prices",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { tip, seats } = yield* stack.deploy(
        Effect.gen(function* () {
          const tip = yield* Polar.Product("Tip", {
            prices: [{ amountType: "custom", minimumAmount: 500, presetAmount: 1000 }],
          });
          const seats = yield* Polar.Product("Seats", {
            recurringInterval: "month",
            prices: [
              {
                amountType: "seat_based",
                tiers: {
                  type: "volume",
                  tiers: [{ bound: 10, unitAmount: 1000 }, { unitAmount: 800 }],
                },
              },
            ],
          });
          return { tip, seats };
        }),
      );
      expect(tip.isRecurring).toEqual(false);
      expect(tip.prices[0]).toMatchObject({
        amountType: "custom",
        minimumAmount: 500,
        presetAmount: 1000,
      });
      expect(seats.prices[0]).toMatchObject({ amountType: "seat_based" });

      // Unchanged prices plan no update, including server-normalized amounts.
      const plan = yield* stack.plan(
        Effect.gen(function* () {
          yield* Polar.Product("Tip", {
            prices: [{ amountType: "custom", minimumAmount: 500, presetAmount: 1000 }],
          });
          yield* Polar.Product("Seats", {
            recurringInterval: "month",
            prices: [
              {
                amountType: "seat_based",
                tiers: {
                  type: "volume",
                  tiers: [{ bound: 10, unitAmount: 1000 }, { unitAmount: 800 }],
                },
              },
            ],
          });
        }),
      );
      expect(plan.resources.Tip?.action).toEqual("noop");
      expect(plan.resources.Seats?.action).toEqual("noop");

      yield* stack.destroy();
      expect(yield* isGone(tip.id)).toEqual(true);
      expect(yield* isGone(seats.id)).toEqual(true);
    }),
  { tags, timeout: 120_000, exclusive: polarSandbox },
);

test.provider(
  "lookup finds a product by id and external id",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const externalId = `alchemy-product-${stack.stage}`;
      const product = yield* stack.deploy(
        Polar.Product("Lookup", {
          prices: [{ amountType: "fixed", priceAmount: 900 }],
          externalId,
        }),
      );
      const provider = yield* Provider.findProvider(Polar.Product);
      expect((yield* provider.lookup!({ id: product.id }))?.id).toEqual(product.id);
      expect((yield* provider.lookup!({ externalId }))?.id).toEqual(product.id);
      yield* stack.destroy();
    }),
  { tags, timeout: 120_000, exclusive: polarSandbox },
);
