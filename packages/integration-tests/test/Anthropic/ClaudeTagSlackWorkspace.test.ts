import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: Anthropic.providers() });

const tags = ["provider:anthropic", "live"];

const claudeTagBeta = ["experimental-claude-tag-2026-10-21"];

const tagged = process.env.ANTHROPIC_TEST_CLAUDE_TAG_CHANNEL ?? "";

test.provider.skipIf(tagged === "")(
  "set a Slack workspace's Claude Tag settings, and put the old ones back",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const [slackWorkspace = ""] = tagged.split("/");
      const read = organizations
        .listSlackWorkspaces({ slack_workspace_id: slackWorkspace, anthropicBeta: claudeTagBeta })
        .pipe(
          Effect.map((listed) => listed.data[0]?.settings.instructions ?? null),
          Anthropic.asAdmin,
        );
      const before = yield* read;

      const set = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Anthropic.ClaudeTagSlackWorkspace("Acme", {
            slackWorkspace,
            instructions: "Set by the Alchemy test suite.",
          });
        }),
      );
      expect(set.slackWorkspace).toBe(slackWorkspace);
      expect(yield* read).toBe("Set by the Alchemy test suite.");

      yield* stack.destroy();
      expect(yield* read).toBe(before);
    }),
  { tags, timeout: 120_000 },
);
