import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: Anthropic.providers() });

const tags = ["provider:anthropic", "live"];

const claudeTagBeta = ["experimental-claude-tag-2026-10-21"];

const tagged = process.env.ANTHROPIC_TEST_CLAUDE_TAG_CHANNEL ?? "";

test.provider.skipIf(tagged !== "")(
  "Claude Tag is refused to a key without the claude_tag scope, with the typed MissingScopes",
  () =>
    Effect.gen(function* () {
      const refused = yield* organizations.listBundles({ anthropicBeta: claudeTagBeta }).pipe(
        Effect.as("listed"),
        Effect.catchTag("MissingScopes", (error) => Effect.succeed(error._tag)),
        Anthropic.asAdmin,
      );
      expect(refused).toBe("MissingScopes");
    }),
  { tags, timeout: 60_000 },
);

// Needs a Slack workspace connected to Claude Tag in the Console:
// ANTHROPIC_TEST_CLAUDE_TAG_CHANNEL is "<slack workspace id>/<channel id>".
test.provider.skipIf(tagged === "")(
  "configure Claude Tag in a Slack channel, change its instructions, and remove the settings",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const [slackWorkspace = "", slackChannel = ""] = tagged.split("/");

      const program = (instructions: string) =>
        Effect.gen(function* () {
          return yield* Anthropic.ClaudeTagSlackChannel("Support", {
            slackWorkspace,
            slackChannel,
            instructions,
            replyMode: "mention_only",
          });
        });

      const channel = yield* stack.deploy(program("Answer from the public docs."));
      expect(channel.slackChannel).toBe(slackChannel);
      const read = organizations
        .getSlackChannel({ id: channel.channelSettingsId, anthropicBeta: claudeTagBeta })
        .pipe(Anthropic.asAdmin);
      expect((yield* read).settings.instructions).toBe("Answer from the public docs.");

      const plan = yield* stack.plan(program("Answer from the public docs."));
      expect(plan.resources.Support?.action).toBe("noop");

      const changed = yield* stack.deploy(program("Answer briefly."));
      expect(changed.channelSettingsId).toBe(channel.channelSettingsId);
      expect((yield* read).settings.instructions).toBe("Answer briefly.");

      yield* stack.destroy();
      const gone = yield* read.pipe(
        Effect.as(false),
        Effect.catchTag("NotFound", () => Effect.succeed(true)),
      );
      expect(gone).toBe(true);
    }),
  { tags, timeout: 120_000 },
);
