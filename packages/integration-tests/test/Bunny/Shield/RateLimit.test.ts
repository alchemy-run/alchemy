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

// Rule names take letters, digits and spaces only.
const alnum = (value: string) => value.replace(/[^a-zA-Z0-9]/g, "");

const rateLimitStatus = (id: number) =>
  shield.getRateLimit({ id }).pipe(
    Effect.map(() => "found" as const),
    Effect.catchTag("RateLimitNotFound", () => Effect.succeed("gone" as const)),
  );

test.provider(
  "create, update, and delete rate limits",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Two rate limits created in one deploy: the Basic plan's whole allowance.
      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
          const zone = yield* Bunny.Shield.Zone("Shield", { pullZoneId: cdn.pullZoneId });
          const login = yield* Bunny.Shield.RateLimit("Login", {
            shieldZoneId: zone.shieldZoneId,
            description: "login attempts",
            conditions: [{ variable: "requestUri", operator: "beginsWith", value: "/login" }],
            requestCount: 10,
            timeframe: 10,
            blockTime: 30,
          });
          const api = yield* Bunny.Shield.RateLimit("Api", {
            shieldZoneId: zone.shieldZoneId,
            name: `${alnum(stack.stage)} api`,
            action: "log",
            conditions: [{ variable: "requestUri", operator: "beginsWith", value: "/api/" }],
            requestCount: 100,
            timeframe: 1,
            blockTime: 60,
          });
          return { cdn, zone, login, api };
        }),
      );
      expect(created.login.shieldZoneId).toEqual(created.zone.shieldZoneId);
      expect(created.login.rateLimitId).toBeGreaterThan(0);
      expect(created.login.action).toEqual("rateLimit");
      expect(created.api.name).toEqual(`${alnum(stack.stage)} api`);
      expect(created.api.action).toEqual("log");
      expect(created.api.rateLimitId).not.toEqual(created.login.rateLimitId);

      const login = yield* shield.getRateLimit({ id: created.login.rateLimitId });
      expect(login.shieldZoneId).toEqual(created.zone.shieldZoneId);
      expect(login.ruleName).toEqual(created.login.name);
      expect(login.ruleDescription).toEqual("login attempts");
      expect(login.ruleConfiguration?.actionType).toEqual(1);
      expect(login.ruleConfiguration?.variableTypes).toEqual({ REQUEST_URI: "" });
      expect(login.ruleConfiguration?.operatorType).toEqual(0);
      expect(login.ruleConfiguration?.value).toEqual("/login");
      expect(login.ruleConfiguration?.requestCount).toEqual(10);
      expect(login.ruleConfiguration?.timeframe).toEqual(10);
      expect(login.ruleConfiguration?.blockTime).toEqual(30);
      expect(login.ruleConfiguration?.counterKeyType).toEqual(0);

      // Change every mutable prop of one in place, and rename the other.
      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
          const zone = yield* Bunny.Shield.Zone("Shield", { pullZoneId: cdn.pullZoneId });
          const login = yield* Bunny.Shield.RateLimit("Login", {
            shieldZoneId: zone.shieldZoneId,
            action: "log",
            severity: "warning",
            transformations: ["lowercase", "urlDecode"],
            conditions: [
              {
                variable: "requestHeaders",
                variableKey: "User-Agent",
                operator: "contains",
                value: "curl",
              },
              { variable: "requestMethod", operator: "strEq", value: "POST", negate: true },
            ],
            requestCount: 20,
            timeframe: 1,
            blockTime: 60,
            counterKey: "host",
          });
          const api = yield* Bunny.Shield.RateLimit("Api", {
            shieldZoneId: zone.shieldZoneId,
            name: `${alnum(stack.stage)} api v2`,
            action: "log",
            conditions: [{ variable: "requestUri", operator: "beginsWith", value: "/api/" }],
            requestCount: 100,
            timeframe: 1,
            blockTime: 60,
          });
          return { cdn, zone, login, api };
        }),
      );
      expect(updated.login.rateLimitId).toEqual(created.login.rateLimitId);
      expect(updated.login.action).toEqual("log");
      expect(updated.api.rateLimitId).toEqual(created.api.rateLimitId);
      expect(updated.api.name).toEqual(`${alnum(stack.stage)} api v2`);

      const changed = yield* shield.getRateLimit({ id: created.login.rateLimitId });
      expect(changed.ruleDescription ?? "").toEqual("");
      expect(changed.ruleConfiguration?.actionType).toEqual(2);
      expect(changed.ruleConfiguration?.severityType).toEqual(1);
      expect(changed.ruleConfiguration?.transformationTypes).toEqual([8, 19]);
      expect(changed.ruleConfiguration?.variableTypes).toEqual({ REQUEST_HEADERS: "User-Agent" });
      expect(changed.ruleConfiguration?.operatorType).toEqual(2);
      expect(changed.ruleConfiguration?.value).toEqual("curl");
      expect(changed.ruleConfiguration?.requestCount).toEqual(20);
      expect(changed.ruleConfiguration?.timeframe).toEqual(1);
      expect(changed.ruleConfiguration?.blockTime).toEqual(60);
      expect(changed.ruleConfiguration?.counterKeyType).toEqual(1);
      expect(
        changed.ruleConfiguration?.chainedRuleConditions?.map((condition) => [
          condition.variableTypes,
          condition.operatorType,
          condition.value,
          condition.isNegated,
        ]),
      ).toEqual([[{ REQUEST_METHOD: "" }, 15, "POST", true]]);
      const renamed = yield* shield.getRateLimit({ id: created.api.rateLimitId });
      expect(renamed.ruleName).toEqual(`${alnum(stack.stage)} api v2`);
      // The rename left the rule's definition alone.
      expect(renamed.ruleConfiguration?.requestCount).toEqual(100);

      // Remove one. An unchanged redeploy then plans nothing.
      const program = Effect.gen(function* () {
        const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
        const zone = yield* Bunny.Shield.Zone("Shield", { pullZoneId: cdn.pullZoneId });
        const api = yield* Bunny.Shield.RateLimit("Api", {
          shieldZoneId: zone.shieldZoneId,
          name: `${alnum(stack.stage)} api v2`,
          action: "log",
          conditions: [{ variable: "requestUri", operator: "beginsWith", value: "/api/" }],
          requestCount: 100,
          timeframe: 1,
          blockTime: 60,
        });
        return { cdn, zone, api };
      });
      const trimmed = yield* stack.deploy(program);
      expect(trimmed.api.rateLimitId).toEqual(created.api.rateLimitId);
      expect(yield* rateLimitStatus(created.login.rateLimitId)).toEqual("gone");
      const remaining = yield* shield.getRateLimits({
        shieldZoneId: created.zone.shieldZoneId,
        page: 1,
        perPage: 50,
      });
      expect((remaining.data ?? []).map((rule) => rule.id)).toEqual([created.api.rateLimitId]);

      const plan = yield* stack.plan(program);
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual([
        "noop",
        "noop",
        "noop",
      ]);

      yield* stack.destroy();
      expect(yield* rateLimitStatus(created.api.rateLimitId)).toEqual("gone");
      expect(yield* waitUntilGone(created.cdn.pullZoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "replace when the rate limit moves to another Shield zone",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Both Shield zones stay deployed while the rate limit moves between them.
      const program = (target: "a" | "b") =>
        Effect.gen(function* () {
          const cdnA = yield* Bunny.CDN.PullZone("A", { originUrl: "https://example.com" });
          const cdnB = yield* Bunny.CDN.PullZone("B", { originUrl: "https://example.com" });
          const a = yield* Bunny.Shield.Zone("ShieldA", { pullZoneId: cdnA.pullZoneId });
          const b = yield* Bunny.Shield.Zone("ShieldB", { pullZoneId: cdnB.pullZoneId });
          const limit = yield* Bunny.Shield.RateLimit("Limit", {
            shieldZoneId: target === "a" ? a.shieldZoneId : b.shieldZoneId,
            conditions: [{ variable: "requestUri", operator: "beginsWith", value: "/" }],
            requestCount: 50,
            timeframe: 10,
            blockTime: 30,
          });
          return { cdnA, cdnB, a, b, limit };
        });

      const first = yield* stack.deploy(program("a"));
      expect(first.limit.shieldZoneId).toEqual(first.a.shieldZoneId);
      expect((yield* shield.getRateLimit({ id: first.limit.rateLimitId })).shieldZoneId).toEqual(
        first.a.shieldZoneId,
      );

      const second = yield* stack.deploy(program("b"));
      expect(second.limit.shieldZoneId).toEqual(first.b.shieldZoneId);
      expect(second.limit.rateLimitId).not.toEqual(first.limit.rateLimitId);
      expect(yield* rateLimitStatus(first.limit.rateLimitId)).toEqual("gone");
      expect((yield* shield.getRateLimit({ id: second.limit.rateLimitId })).shieldZoneId).toEqual(
        first.b.shieldZoneId,
      );

      yield* stack.destroy();
      expect(yield* rateLimitStatus(second.limit.rateLimitId)).toEqual("gone");
      expect(yield* waitUntilGone(first.cdnA.pullZoneId)).toEqual("gone");
      expect(yield* waitUntilGone(first.cdnB.pullZoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

// The Basic plan allows a timeframe of at most 10 seconds. This proves the
// typed tag on the create and the update, at no cost.
test.provider(
  "the Basic plan refuses a long timeframe with RateLimitPlanRestriction",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (timeframe: 10 | 60) =>
        Effect.gen(function* () {
          const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
          const zone = yield* Bunny.Shield.Zone("Shield", { pullZoneId: cdn.pullZoneId });
          const limit = yield* Bunny.Shield.RateLimit("Limit", {
            shieldZoneId: zone.shieldZoneId,
            conditions: [{ variable: "requestUri", operator: "beginsWith", value: "/" }],
            requestCount: 50,
            timeframe,
            blockTime: 30,
          });
          return { cdn, zone, limit };
        });
      const deployed = yield* stack.deploy(program(10));
      expect(deployed.zone.plan).toEqual("basic");

      const configuration = {
        actionType: 1,
        variableTypes: { REQUEST_URI: "" },
        operatorType: 0,
        value: "/",
        requestCount: 50,
        counterKeyType: 0,
        timeframe: 60,
        blockTime: 30,
      };
      const onCreate = yield* shield
        .createRateLimit({
          shieldZoneId: deployed.zone.shieldZoneId,
          ruleName: "probe",
          ruleConfiguration: configuration,
        })
        .pipe(Effect.flip);
      expect(onCreate._tag).toEqual("RateLimitPlanRestriction");
      const onUpdate = yield* shield
        .updateRateLimit({
          id: deployed.limit.rateLimitId,
          ruleName: deployed.limit.name,
          ruleConfiguration: configuration,
        })
        .pipe(Effect.flip);
      expect(onUpdate._tag).toEqual("RateLimitPlanRestriction");

      // The resource surfaces it: the deploy fails and the rate limit is unchanged.
      const refused = yield* stack.deploy(program(60)).pipe(Effect.flip);
      expect(String(refused)).toContain("Timeframe");
      const kept = yield* shield.getRateLimit({ id: deployed.limit.rateLimitId });
      expect(kept.ruleConfiguration?.timeframe).toEqual(10);

      yield* stack.destroy();
      expect(yield* waitUntilGone(deployed.cdn.pullZoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
