import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: Anthropic.providers() });

const tags = ["provider:anthropic", "live"];

const pluginsBeta = ["ce-plugins-2026-09-01"];

// Plugins and Claude Tag each take an Admin API key with a scope of their
// own (`write:plugins`, `write:claude_tag`). A key with `api:admin` alone
// is refused, with a typed error that names the missing scope.
const scoped = !!process.env.ANTHROPIC_TEST_PLUGINS;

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
