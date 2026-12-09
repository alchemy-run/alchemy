import * as Polar from "@alchemy.run/polar";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { checkoutLinksGet } from "@distilled.cloud/polar";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import { polarSandbox } from "./limit.ts";

const { test } = Test.make({ providers: Polar.providers() });

const tags = ["provider:polar", "provider:polar:checkout-link", "live"];

const isGone = (id: string) =>
  checkoutLinksGet({ id }).pipe(
    Effect.as(false),
    Effect.catchTag("NotFound", () => Effect.succeed(true)),
  );

const catalog = Effect.gen(function* () {
  const monthly = yield* Polar.Product("LinkMonthly", {
    recurringInterval: "month",
    prices: [{ amountType: "fixed", priceAmount: 1500 }],
  });
  const yearly = yield* Polar.Product("LinkYearly", {
    recurringInterval: "year",
    prices: [{ amountType: "fixed", priceAmount: 15000 }],
  });
  return { monthly, yearly };
});

test.provider(
  "create and update a checkout link without changing its URL",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(
        Effect.gen(function* () {
          const { monthly } = yield* catalog;
          const link = yield* Polar.CheckoutLink("Buy", {
            products: [monthly.id],
            label: "Alchemy pricing page",
            successUrl: "https://example.com/welcome?checkout_id={CHECKOUT_ID}",
            metadata: { source: "pricing" },
          });
          return { monthly, link };
        }),
      );
      expect(first.link.url).toMatch(/^https:\/\//);
      expect(first.link.products).toEqual([first.monthly.id]);
      expect(first.link.allowDiscountCodes).toEqual(true);
      const fetched = yield* checkoutLinksGet({ id: first.link.id });
      expect(fetched.metadata[Polar.alchemyMetadataKeys.id]).toEqual("Buy");
      expect(fetched.label).toEqual("Alchemy pricing page");

      const second = yield* stack.deploy(
        Effect.gen(function* () {
          const { monthly, yearly } = yield* catalog;
          const link = yield* Polar.CheckoutLink("Buy", {
            products: [monthly.id, yearly.id],
            allowDiscountCodes: false,
            requireBillingAddress: true,
          });
          return { monthly, yearly, link };
        }),
      );
      expect(second.link.id).toEqual(first.link.id);
      expect(second.link.url).toEqual(first.link.url);
      const refetched = yield* checkoutLinksGet({ id: first.link.id });
      expect(refetched.products.map((product) => product.id).sort()).toEqual(
        [second.monthly.id, second.yearly.id].sort(),
      );
      expect(refetched.allow_discount_codes).toEqual(false);
      expect(refetched.require_billing_address).toEqual(true);
      expect(refetched.label).toBeNull();
      expect(refetched.success_url).toBeNull();

      const provider = yield* Provider.findProvider(Polar.CheckoutLink);
      expect((yield* provider.list()).map((link) => link.id)).toContain(first.link.id);

      yield* stack.destroy();
      expect(yield* isGone(first.link.id)).toEqual(true);
    }),
  { tags, timeout: 120_000, exclusive: polarSandbox },
);
