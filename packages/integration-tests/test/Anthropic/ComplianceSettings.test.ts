import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/anthropic/organizations";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: Anthropic.providers() });

const enabled = organizations.getComplianceSettings({}).pipe(
  Effect.map((settings) => settings.state.type === "enabled"),
  Anthropic.asAdmin,
);

// The organization has one compliance setting, and turning it on starts
// recording the organization's activity. So the suite declares the value
// the organization already has: the setting is read, converged and put
// back without ever being flipped.
test.provider(
  "declares the organization's compliance setting as it is, and leaves it on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* enabled;

      const settings = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Anthropic.ComplianceSettings("Compliance", { enabled: before });
        }),
      );
      expect(settings.enabled).toBe(before);
      expect(settings.enabledBefore).toBe(before);
      expect(yield* enabled).toBe(before);

      const plan = yield* stack.plan(
        Effect.gen(function* () {
          return yield* Anthropic.ComplianceSettings("Compliance", { enabled: before });
        }),
      );
      expect(plan.resources.Compliance?.action).toBe("noop");

      yield* stack.destroy();
      expect(yield* enabled).toBe(before);
    }),
  {
    tags: ["provider:anthropic", "live"],
    timeout: 120_000,
    exclusive: "anthropic:compliance-settings",
  },
);

// Turning the Compliance API on changes what the organization records, so
// the flip runs only when asked.
test.provider.skipIf(!process.env.ANTHROPIC_TEST_COMPLIANCE)(
  "turns the Compliance API on, and puts the old value back on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* enabled;

      const settings = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Anthropic.ComplianceSettings("Compliance", { enabled: !before });
        }),
      );
      expect(settings.enabled).toBe(!before);
      expect(settings.enabledBefore).toBe(before);
      expect(yield* enabled).toBe(!before);

      yield* stack.destroy();
      expect(yield* enabled).toBe(before);
    }),
  {
    tags: ["provider:anthropic", "live"],
    timeout: 120_000,
    exclusive: "anthropic:compliance-settings",
  },
);
