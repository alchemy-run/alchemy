import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: Anthropic.providers() });

const tags = ["provider:anthropic", "live"];

test.provider.skipIf(!process.env.ANTHROPIC_TEST_MANAGED_SETTINGS)(
  "declare the organization's Claude Code settings mode as it is, and leave it on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const anthropicBeta = ["ce-claude-code-managed-settings-2026-10-06"];
      const read = organizations.getClaudeCodeManagedSettingsConfiguration({ anthropicBeta }).pipe(
        Effect.map((configuration) => configuration.mode.type),
        Anthropic.asAdmin,
      );
      const before = yield* read;

      // The mode the organization already has: converged, never flipped.
      const settings = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Anthropic.ClaudeCodeSettings("ClaudeCode", {
            mode: before === "organization" ? "organization" : "rbac_groups",
          });
        }),
      );
      expect(settings.mode).toBe(before);
      expect(settings.before.mode).toBe(before);

      yield* stack.destroy();
      expect(yield* read).toBe(before);
    }),
  { tags, timeout: 120_000, exclusive: "anthropic:claude-code-settings" },
);
