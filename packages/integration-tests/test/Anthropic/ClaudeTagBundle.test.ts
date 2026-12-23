import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: Anthropic.providers() });

const tags = ["provider:anthropic", "live"];

const claudeTagBeta = ["experimental-claude-tag-2026-10-21"];

const tagged = process.env.ANTHROPIC_TEST_CLAUDE_TAG_CHANNEL ?? "";

const bundle = process.env.ANTHROPIC_TEST_CLAUDE_TAG_BUNDLE ?? "";

test.provider.skipIf(bundle === "" || tagged === "")(
  "apply a Claude Tag bundle to a channel, then remove the target",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const [, slackChannel = ""] = tagged.split("/");
      const targets = organizations
        .listBundleTargets({ bundle_id: bundle, anthropicBeta: claudeTagBeta })
        .pipe(
          Effect.map((listed) =>
            listed.data.flatMap((target) =>
              "slack_channel_id" in target ? [target.slack_channel_id] : [],
            ),
          ),
          Anthropic.asAdmin,
        );

      const applied = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Anthropic.ClaudeTagBundle("Runbooks", {
            bundle,
            slackChannels: [slackChannel],
          });
        }),
      );
      expect(applied.slackChannels).toEqual([slackChannel]);
      expect(yield* targets).toContain(slackChannel);

      yield* stack.destroy();
      expect(yield* targets).not.toContain(slackChannel);
    }),
  { tags, timeout: 120_000 },
);
