import * as Bunny from "@alchemy.run/bunny";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import * as shield from "@distilled.cloud/bunny/shield";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Bunny.providers() });

const tags = ["provider:bunny", "provider:bunny:shield", "live"];

const waitUntilGone = (id: number) =>
  core.getPullZone({ id }).pipe(
    Effect.map(() => "found" as const),
    Effect.catchTag("PullZoneNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

// The free Basic plan allows no custom WAF rule (`customWafRulesLimit: 0`).
// This proves the typed tag the lifecycle in Advanced.test.ts is gated on, at
// no cost.
test.provider(
  "the Basic plan refuses a custom WAF rule with CustomWafRuleLimitReached",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
          const zone = yield* Bunny.Shield.Zone("Shield", { pullZoneId: cdn.pullZoneId });
          return { cdn, zone };
        }),
      );
      expect(deployed.zone.plan).toEqual("basic");
      expect(deployed.zone.customWafRulesLimit).toEqual(0);

      const refused = yield* shield
        .createCustomWAFRule({
          shieldZoneId: deployed.zone.shieldZoneId,
          ruleName: "probe",
          ruleConfiguration: {
            actionType: 1,
            variableTypes: { REQUEST_URI: "" },
            operatorType: 0,
            value: "/admin",
          },
        })
        .pipe(Effect.flip);
      expect(refused._tag).toEqual("CustomWafRuleLimitReached");

      // The resource surfaces it: the deploy fails and no rule is left behind.
      const failed = yield* stack
        .deploy(
          Effect.gen(function* () {
            const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
            const zone = yield* Bunny.Shield.Zone("Shield", { pullZoneId: cdn.pullZoneId });
            return yield* Bunny.Shield.WafRule("BlockAdmin", {
              shieldZoneId: zone.shieldZoneId,
              action: "block",
              conditions: [{ variable: "requestUri", operator: "beginsWith", value: "/admin" }],
            });
          }),
        )
        .pipe(Effect.flip);
      expect(String(failed)).toContain("Custom WAF Rules");
      const rules = yield* shield.getCustomWAFRules({
        shieldZoneId: deployed.zone.shieldZoneId,
        page: 1,
        perPage: 50,
      });
      expect(rules.data ?? []).toEqual([]);

      yield* stack.destroy();
      expect(yield* waitUntilGone(deployed.cdn.pullZoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
