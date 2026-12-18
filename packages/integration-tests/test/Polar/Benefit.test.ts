import * as Polar from "@alchemy.run/polar";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { benefitsGet } from "@distilled.cloud/polar";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import { polarSandbox } from "./limit.ts";

const { test } = Test.make({ providers: Polar.providers() });

const tags = ["provider:polar", "provider:polar:benefit", "live"];

/** A deleted benefit reads back with `is_deleted` or as not found. */
const isGone = (id: string) =>
  benefitsGet({ id }).pipe(
    Effect.map((benefit) => benefit.is_deleted),
    Effect.catchTag("NotFound", () => Effect.succeed(true)),
  );

test.provider(
  "feature flag: create, update, replace on type change, delete",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Polar.Benefit("Entitlement", {
          type: "feature_flag",
          description: "Alchemy SSO",
          metadata: { tier: "team" },
        }),
      );
      expect(created.type).toEqual("feature_flag");
      expect(created.visibility).toEqual("public");
      const fetched = yield* benefitsGet({ id: created.id });
      expect(fetched.description).toEqual("Alchemy SSO");
      expect(fetched.metadata[Polar.alchemyMetadataKeys.id]).toEqual("Entitlement");
      expect(fetched.metadata.tier).toEqual("team");

      const plan = yield* stack.plan(
        Polar.Benefit("Entitlement", {
          type: "feature_flag",
          description: "Alchemy SSO",
          metadata: { tier: "team" },
        }),
      );
      expect(plan.resources.Entitlement?.action).toEqual("noop");

      const updated = yield* stack.deploy(
        Polar.Benefit("Entitlement", {
          type: "feature_flag",
          description: "Alchemy SAML SSO",
          visibility: "private",
          metadata: { tier: "enterprise" },
        }),
      );
      expect(updated.id).toEqual(created.id);
      const refetched = yield* benefitsGet({ id: created.id });
      expect(refetched.description).toEqual("Alchemy SAML SSO");
      expect(refetched.visibility).toEqual("private");
      expect(refetched.metadata.tier).toEqual("enterprise");

      const replaced = yield* stack.deploy(
        Polar.Benefit("Entitlement", {
          type: "custom",
          description: "Alchemy support",
          note: "Email support@example.com",
        }),
      );
      expect(replaced.id).not.toEqual(created.id);
      expect(replaced.type).toEqual("custom");
      expect(replaced.properties.note).toEqual("Email support@example.com");
      expect(yield* isGone(created.id)).toEqual(true);

      const provider = yield* Provider.findProvider(Polar.Benefit);
      expect((yield* provider.list()).map((benefit) => benefit.id)).toContain(replaced.id);

      yield* stack.destroy();
      expect(yield* isGone(replaced.id)).toEqual(true);
    }),
  { tags, timeout: 120_000, exclusive: polarSandbox },
);

test.provider(
  "meter credit and license key benefits",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (units: number, limit: number) =>
        Effect.gen(function* () {
          const meter = yield* Polar.Meter("CreditMeter", {
            filter: {
              conjunction: "and",
              clauses: [{ property: "name", operator: "eq", value: "credit_call" }],
            },
            aggregation: { func: "count" },
          });
          const credits = yield* Polar.Benefit("Credits", {
            type: "meter_credit",
            description: "Alchemy credits",
            meterId: meter.id,
            units,
            rollover: true,
          });
          const keys = yield* Polar.Benefit("Keys", {
            type: "license_keys",
            description: "Alchemy license",
            prefix: "ALCH",
            expires: { ttl: 1, timeframe: "year" },
            activations: { limit, enableCustomerAdmin: true },
          });
          return { meter, credits, keys };
        });

      const first = yield* stack.deploy(program(100, 2));
      expect(first.credits.properties).toMatchObject({
        meter_id: first.meter.id,
        units: 100,
        rollover: true,
      });
      expect(first.keys.properties).toMatchObject({
        prefix: "ALCH",
        expires: { ttl: 1, timeframe: "year" },
      });

      const second = yield* stack.deploy(program(250, 5));
      expect(second.credits.id).toEqual(first.credits.id);
      expect(second.keys.id).toEqual(first.keys.id);
      const credits = yield* benefitsGet({ id: first.credits.id });
      expect((credits.properties as { units: number }).units).toEqual(250);
      const keys = yield* benefitsGet({ id: first.keys.id });
      expect((keys.properties as { activations: { limit: number } }).activations.limit).toEqual(5);

      yield* stack.destroy();
      expect(yield* isGone(first.credits.id)).toEqual(true);
      expect(yield* isGone(first.keys.id)).toEqual(true);
    }),
  { tags, timeout: 120_000, exclusive: polarSandbox },
);
