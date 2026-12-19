import * as Bunny from "@alchemy.run/bunny";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Bunny.providers() });

const tags = ["provider:bunny", "provider:bunny:cdn", "live"];

const rulesOf = (pullZoneId: number) =>
  core.getPullZone({ id: pullZoneId }).pipe(Effect.map((zone) => zone.EdgeRules ?? []));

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

test.provider(
  "create, update, disable, and delete edge rules",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Two rules created in one deploy: neither create may lose the other.
      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
          const header = yield* Bunny.CDN.EdgeRule("Header", {
            pullZoneId: cdn.pullZoneId,
            actionType: "setResponseHeader",
            actionParameter1: "X-Alchemy",
            actionParameter2: "1",
            triggers: [{ type: "url", patternMatches: ["https://example.com/assets/*"] }],
            description: "header",
          });
          const block = yield* Bunny.CDN.EdgeRule("Block", {
            pullZoneId: cdn.pullZoneId,
            actionType: "blockRequest",
            triggers: [{ type: "countryCode", patternMatches: ["KP"] }],
          });
          return { cdn, header, block };
        }),
      );
      expect(created.header.pullZoneId).toEqual(created.cdn.pullZoneId);
      expect(created.header.edgeRuleId).toMatch(/^[0-9a-f-]{36}$/);
      expect(created.header.enabled).toEqual(true);
      expect(created.block.edgeRuleId).not.toEqual(created.header.edgeRuleId);

      const initial = yield* rulesOf(created.cdn.pullZoneId);
      expect(initial.map((rule) => rule.Guid).sort()).toEqual(
        [created.header.edgeRuleId, created.block.edgeRuleId].sort(),
      );
      const header = initial.find((rule) => rule.Guid === created.header.edgeRuleId);
      expect(header?.ActionType).toEqual(5);
      expect(header?.ActionParameter1).toEqual("X-Alchemy");
      expect(header?.ActionParameter2).toEqual("1");
      expect(header?.Description).toEqual("header");
      expect(header?.Triggers?.map((trigger) => [trigger.Type, trigger.PatternMatches])).toEqual([
        [0, ["https://example.com/assets/*"]],
      ]);
      const block = initial.find((rule) => rule.Guid === created.block.edgeRuleId);
      expect(block?.ActionType).toEqual(4);
      expect(block?.Triggers?.[0]?.Type).toEqual(4);

      // Change the action, triggers, extra actions and order in place.
      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
          const header = yield* Bunny.CDN.EdgeRule("Header", {
            pullZoneId: cdn.pullZoneId,
            actionType: "overrideCacheTime",
            actionParameter1: "60",
            extraActions: [
              {
                actionType: "setResponseHeader",
                actionParameter1: "X-Cache-Rule",
                actionParameter2: "api",
              },
            ],
            triggerMatchingType: "all",
            triggers: [
              { type: "url", patternMatches: ["https://example.com/api/*"] },
              { type: "requestMethod", patternMatches: ["POST"], patternMatchingType: "none" },
            ],
            orderIndex: 7,
          });
          const block = yield* Bunny.CDN.EdgeRule("Block", {
            pullZoneId: cdn.pullZoneId,
            actionType: "blockRequest",
            triggers: [{ type: "countryCode", patternMatches: ["KP"] }],
            enabled: false,
          });
          return { cdn, header, block };
        }),
      );
      expect(updated.header.edgeRuleId).toEqual(created.header.edgeRuleId);
      expect(updated.header.orderIndex).toEqual(7);
      expect(updated.block.edgeRuleId).toEqual(created.block.edgeRuleId);
      expect(updated.block.enabled).toEqual(false);

      const changed = yield* rulesOf(created.cdn.pullZoneId);
      expect(changed.length).toEqual(2);
      const cache = changed.find((rule) => rule.Guid === created.header.edgeRuleId);
      expect(cache?.ActionType).toEqual(3);
      expect(cache?.ActionParameter1).toEqual("60");
      expect(cache?.Description ?? "").toEqual("");
      expect(cache?.TriggerMatchingType).toEqual(1);
      expect(cache?.OrderIndex).toEqual(7);
      expect(
        cache?.Triggers?.map((trigger) => [
          trigger.Type,
          trigger.PatternMatches,
          trigger.PatternMatchingType,
        ]),
      ).toEqual([
        [0, ["https://example.com/api/*"], 0],
        [9, ["POST"], 2],
      ]);
      expect(
        cache?.ExtraActions?.map((action) => [
          action.ActionType,
          action.ActionParameter1,
          action.ActionParameter2,
        ]),
      ).toEqual([[5, "X-Cache-Rule", "api"]]);
      const disabled = changed.find((rule) => rule.Guid === created.block.edgeRuleId);
      expect(disabled?.Enabled).toEqual(false);
      // Disabling left the rule's definition alone.
      expect(disabled?.ActionType).toEqual(4);
      expect(disabled?.Triggers?.[0]?.PatternMatches).toEqual(["KP"]);

      // Remove one rule; re-enable the other. An unchanged redeploy then plans nothing.
      const program = Effect.gen(function* () {
        const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
        const block = yield* Bunny.CDN.EdgeRule("Block", {
          pullZoneId: cdn.pullZoneId,
          actionType: "blockRequest",
          triggers: [{ type: "countryCode", patternMatches: ["KP"] }],
        });
        return { cdn, block };
      });
      const trimmed = yield* stack.deploy(program);
      expect(trimmed.block.edgeRuleId).toEqual(created.block.edgeRuleId);
      expect(trimmed.block.enabled).toEqual(true);

      const remaining = yield* rulesOf(created.cdn.pullZoneId);
      expect(remaining.map((rule) => [rule.Guid, rule.Enabled])).toEqual([
        [created.block.edgeRuleId, true],
      ]);

      const plan = yield* stack.plan(program);
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop", "noop"]);

      yield* stack.destroy();
      expect(yield* waitUntilGone(created.cdn.pullZoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "replace when the rule moves to another pull zone",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Both pull zones stay deployed while the rule moves between them.
      const program = (target: "a" | "b") =>
        Effect.gen(function* () {
          const a = yield* Bunny.CDN.PullZone("A", { originUrl: "https://example.com" });
          const b = yield* Bunny.CDN.PullZone("B", { originUrl: "https://example.com" });
          const rule = yield* Bunny.CDN.EdgeRule("Rule", {
            pullZoneId: target === "a" ? a.pullZoneId : b.pullZoneId,
            actionType: "forceSsl",
            triggers: [{ type: "url", patternMatches: ["*"] }],
          });
          return { a, b, rule };
        });

      const first = yield* stack.deploy(program("a"));
      expect(first.rule.pullZoneId).toEqual(first.a.pullZoneId);
      expect((yield* rulesOf(first.a.pullZoneId)).map((rule) => rule.Guid)).toEqual([
        first.rule.edgeRuleId,
      ]);

      const second = yield* stack.deploy(program("b"));
      expect(second.rule.pullZoneId).toEqual(first.b.pullZoneId);
      expect(second.rule.edgeRuleId).not.toEqual(first.rule.edgeRuleId);
      expect(yield* rulesOf(first.a.pullZoneId)).toEqual([]);
      expect((yield* rulesOf(first.b.pullZoneId)).map((rule) => rule.Guid)).toEqual([
        second.rule.edgeRuleId,
      ]);

      yield* stack.destroy();
      expect(yield* waitUntilGone(first.a.pullZoneId)).toEqual("gone");
      expect(yield* waitUntilGone(first.b.pullZoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
