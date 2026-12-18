import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: Anthropic.providers() });

const tags = ["provider:anthropic", "live"];

const pluginsBeta = ["ce-plugins-2026-09-01"];

// The four below configure things made in the Console (a marketplace, a
// connected Slack workspace, a bundle) or the organization's one Claude
// Code configuration. Each runs when its id is given and the key has the
// scope.
const marketplace = process.env.ANTHROPIC_TEST_PLUGIN_MARKETPLACE ?? "";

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
