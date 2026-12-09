import * as Polar from "@alchemy.run/polar";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { discountsGet } from "@distilled.cloud/polar";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";
import { polarSandbox } from "./limit.ts";

const { test } = Test.make({ providers: Polar.providers() });

const tags = ["provider:polar", "provider:polar:discount", "live"];

const isGone = (id: string) =>
  discountsGet({ id }).pipe(
    Effect.as(false),
    Effect.catchTag("NotFound", () => Effect.succeed(true)),
  );

test.provider(
  "percentage then fixed discount, scoped to a product",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      // Codes are unique in the organization: derive one per user and worktree.
      const code = `ALC${stack.stage.replace(/[^a-zA-Z0-9]/g, "").slice(-12)}`.toUpperCase();

      const created = yield* stack.deploy(
        Polar.Discount("Launch", {
          name: "Alchemy launch",
          code,
          type: "percentage",
          basisPoints: 2500,
          duration: "repeating",
          durationInMonths: 3,
          metadata: { campaign: "launch" },
        }),
      );
      expect(created.code).toEqual(code);
      expect(created.basisPoints).toEqual(2500);
      expect(created.durationInMonths).toEqual(3);
      const fetched = yield* discountsGet({ id: created.id });
      expect(fetched.metadata[Polar.alchemyMetadataKeys.id]).toEqual("Launch");

      const plan = yield* stack.plan(
        Polar.Discount("Launch", {
          name: "Alchemy launch",
          code,
          type: "percentage",
          basisPoints: 2500,
          duration: "repeating",
          durationInMonths: 3,
          metadata: { campaign: "launch" },
        }),
      );
      expect(plan.resources.Launch?.action).toEqual("noop");

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          const product = yield* Polar.Product("DiscountedProduct", {
            prices: [{ amountType: "fixed", priceAmount: 1000 }],
          });
          const discount = yield* Polar.Discount("Launch", {
            name: "Alchemy ten off",
            type: "percentage",
            basisPoints: 1000,
            duration: "repeating",
            durationInMonths: 3,
            products: [product.id],
            maxRedemptions: 10,
          });
          return { product, discount };
        }),
      );
      expect(updated.discount.id).toEqual(created.id);
      const refetched = yield* discountsGet({ id: created.id });
      expect(refetched.name).toEqual("Alchemy ten off");
      expect(refetched.code).toBeNull();
      expect("basis_points" in refetched ? refetched.basis_points : undefined).toEqual(1000);
      expect(refetched.max_redemptions).toEqual(10);
      expect(refetched.products.map((product) => product.id)).toEqual([updated.product.id]);

      const provider = yield* Provider.findProvider(Polar.Discount);
      expect((yield* provider.list()).map((discount) => discount.id)).toContain(created.id);

      // Polar can't change a type or duration, so a new one replaces the discount.
      const replaced = yield* stack.deploy(
        Polar.Discount("Launch", {
          type: "fixed",
          amounts: { usd: 500 },
          duration: "once",
        }),
      );
      expect(replaced.id).not.toEqual(created.id);
      expect(replaced.duration).toEqual("once");
      expect(replaced.amounts).toEqual({ usd: 500 });
      expect(yield* isGone(created.id)).toEqual(true);

      yield* stack.destroy();
      expect(yield* isGone(replaced.id)).toEqual(true);
    }).pipe(Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info")),
  { tags, timeout: 120_000, exclusive: polarSandbox },
);
