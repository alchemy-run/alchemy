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

const ruleStatus = (id: number) =>
  shield.getCustomWAFRule({ id }).pipe(
    Effect.map(() => "found" as const),
    Effect.catchTag("CustomWafRuleNotFound", () => Effect.succeed("gone" as const)),
  );

// The free Basic plan allows no custom WAF rule (`customWafRulesLimit: 0`).
// This proves the typed tag the lifecycle below is gated on, at no cost.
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

// Custom WAF rules need the Advanced Shield plan, which bunny.net bills per
// zone and month. Set BUNNY_TEST_SHIELD_ADVANCED=1 on an account that may be
// billed for it; the test puts its zone on `advanced` and destroys it.
test.provider.skipIf(!process.env.BUNNY_TEST_SHIELD_ADVANCED)(
  "create, update, and delete custom WAF rules",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
          const zone = yield* Bunny.Shield.Zone("Shield", {
            pullZoneId: cdn.pullZoneId,
            plan: "advanced",
          });
          const rule = yield* Bunny.Shield.WafRule("BlockAdmin", {
            shieldZoneId: zone.shieldZoneId,
            description: "admin area",
            action: "block",
            conditions: [{ variable: "requestUri", operator: "beginsWith", value: "/admin" }],
          });
          return { cdn, zone, rule };
        }),
      );
      expect(created.zone.plan).toEqual("advanced");
      expect(created.rule.shieldZoneId).toEqual(created.zone.shieldZoneId);
      expect(created.rule.action).toEqual("block");

      const initial = yield* shield.getCustomWAFRule({ id: created.rule.wafRuleId });
      expect(initial.shieldZoneId).toEqual(created.zone.shieldZoneId);
      expect(initial.ruleName).toEqual(created.rule.name);
      expect(initial.ruleDescription).toEqual("admin area");
      expect(initial.ruleConfiguration?.actionType).toEqual(1);
      expect(initial.ruleConfiguration?.variableTypes).toEqual({ REQUEST_URI: "" });
      expect(initial.ruleConfiguration?.operatorType).toEqual(0);
      expect(initial.ruleConfiguration?.value).toEqual("/admin");

      // Change every mutable prop in place.
      const program = Effect.gen(function* () {
        const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
        const zone = yield* Bunny.Shield.Zone("Shield", {
          pullZoneId: cdn.pullZoneId,
          plan: "advanced",
        });
        const rule = yield* Bunny.Shield.WafRule("BlockAdmin", {
          shieldZoneId: zone.shieldZoneId,
          name: "Admin from office",
          action: "log",
          severity: "critical",
          transformations: ["lowercase", "normalizePath"],
          conditions: [
            { variable: "requestUri", operator: "beginsWith", value: "/admin" },
            { variable: "remoteAddr", operator: "ipMatch", value: "203.0.113.0/24", negate: true },
          ],
        });
        return { cdn, zone, rule };
      });
      const updated = yield* stack.deploy(program);
      expect(updated.rule.wafRuleId).toEqual(created.rule.wafRuleId);
      expect(updated.rule.name).toEqual("Admin from office");
      expect(updated.rule.action).toEqual("log");

      const changed = yield* shield.getCustomWAFRule({ id: created.rule.wafRuleId });
      expect(changed.ruleDescription ?? "").toEqual("");
      expect(changed.ruleConfiguration?.actionType).toEqual(2);
      expect(changed.ruleConfiguration?.severityType).toEqual(2);
      expect(changed.ruleConfiguration?.transformationTypes).toEqual([8, 10]);
      expect(
        changed.ruleConfiguration?.chainedRuleConditions?.map((condition) => [
          condition.variableTypes,
          condition.operatorType,
          condition.value,
          condition.isNegated,
        ]),
      ).toEqual([[{ REMOTE_ADDR: "" }, 13, "203.0.113.0/24", true]]);

      const plan = yield* stack.plan(program);
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual([
        "noop",
        "noop",
        "noop",
      ]);

      yield* stack.destroy();
      expect(yield* ruleStatus(created.rule.wafRuleId)).toEqual("gone");
      const zone = yield* shield.getShieldZoneConfiguration({
        shieldZoneId: created.zone.shieldZoneId,
      });
      // Destroying the zone resource stops the billing.
      expect(zone.data?.planType ?? 0).toEqual(0);
      expect(yield* waitUntilGone(created.cdn.pullZoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
