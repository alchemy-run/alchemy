import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: Anthropic.providers() });

const tags = ["provider:anthropic", "live"];
const pluginsBeta = ["ce-plugins-2026-09-01"];
const claudeTagBeta = ["experimental-claude-tag-2026-10-21"];

// Plugins and Claude Tag each take an Admin API key with a scope of their
// own (`write:plugins`, `write:claude_tag`). A key with `api:admin` alone
// is refused, with a typed error that names the missing scope.
const scoped = !!process.env.ANTHROPIC_TEST_PLUGINS;
const tagged = process.env.ANTHROPIC_TEST_CLAUDE_TAG_CHANNEL ?? "";

test.provider.skipIf(scoped)(
  "plugins are refused to a key without the plugins scope, with the typed MissingScopes",
  () =>
    Effect.gen(function* () {
      const refused = yield* organizations.listPlugins({ anthropicBeta: pluginsBeta }).pipe(
        Effect.as("listed"),
        Effect.catchTag("MissingScopes", (error) => Effect.succeed(error._tag)),
        Anthropic.asAdmin,
      );
      expect(refused).toBe("MissingScopes");
    }),
  { tags, timeout: 60_000 },
);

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

/** One plugin per stage: two people running the suite never share a name. */
const pluginName = (stage: string) =>
  `alchemy-test-${stage.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

const manifest = (name: string, version: string) =>
  JSON.stringify({ name, version, description: "A test plugin." });

test.provider.skipIf(!scoped)(
  "publish a plugin, publish a new version when its files change, and remove it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (version: string, command: string) =>
        Effect.gen(function* () {
          return yield* Anthropic.Plugin("Reviewer", {
            files: {
              ".claude-plugin/plugin.json": manifest(pluginName(stack.stage), version),
              "commands/review.md": command,
            },
            installation: "available",
          });
        });

      const plugin = yield* stack.deploy(program("1.0.0", "Review the diff."));
      expect(plugin.name).toBe(pluginName(stack.stage));
      const created = yield* organizations
        .getPlugin({ plugin_id: plugin.pluginId, anthropicBeta: pluginsBeta })
        .pipe(Anthropic.asAdmin);
      expect(created.served_version_id).toBe(plugin.servedVersion);
      expect(created.organization_installation_preference).toBe("available");

      // Unchanged files plan nothing.
      const plan = yield* stack.plan(program("1.0.0", "Review the diff."));
      expect(plan.resources.Reviewer?.action).toBe("noop");

      // A changed file is a new version of the same plugin, and it is served.
      const updated = yield* stack.deploy(program("1.1.0", "Review the diff for security."));
      expect(updated.pluginId).toBe(plugin.pluginId);
      expect(updated.servedVersion).not.toBe(plugin.servedVersion);
      expect(updated.contentHash).not.toBe(plugin.contentHash);

      yield* stack.destroy();
      const gone = yield* organizations
        .getPlugin({ plugin_id: plugin.pluginId, anthropicBeta: pluginsBeta })
        .pipe(
          Effect.as(false),
          Effect.catchTag("NotFound", () => Effect.succeed(true)),
          Anthropic.asAdmin,
        );
      expect(gone).toBe(true);
    }),
  { tags, timeout: 120_000 },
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

// The four below configure things made in the Console (a marketplace, a
// connected Slack workspace, a bundle) or the organization's one Claude
// Code configuration. Each runs when its id is given and the key has the
// scope.
const marketplace = process.env.ANTHROPIC_TEST_PLUGIN_MARKETPLACE ?? "";
const bundle = process.env.ANTHROPIC_TEST_CLAUDE_TAG_BUNDLE ?? "";

test.provider.skipIf(marketplace === "")(
  "set a plugin marketplace's default installation, and put the old one back",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const read = organizations
        .getPluginMarketplace({ marketplace_id: marketplace, anthropicBeta: pluginsBeta })
        .pipe(Anthropic.asAdmin);
      const before = (yield* read).default_installation_preference;
      const other = before === "available" ? "not_available" : "available";

      const set = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Anthropic.PluginMarketplace("Internal", {
            marketplace,
            defaultInstallation: other,
          });
        }),
      );
      expect(set.defaultInstallation).toBe(other);
      expect((yield* read).default_installation_preference).toBe(other);

      yield* stack.destroy();
      expect((yield* read).default_installation_preference).toBe(before);
    }),
  { tags, timeout: 120_000 },
);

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
