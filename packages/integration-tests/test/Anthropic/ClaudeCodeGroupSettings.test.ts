import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as betaOrganizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: Anthropic.providers() });

const tags = ["provider:anthropic", "live"];

const anthropicBeta = ["efs-2026-10-01"];

// Claude Code managed settings are a plan feature, and apply to an RBAC
// group, which takes an OAuth token to create.
test.provider.skipIf(!process.env.ANTHROPIC_TEST_MANAGED_SETTINGS)(
  "enforce Claude Code settings for a group, change them, and remove them",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const anthropicBeta = ["ce-claude-code-managed-settings-2026-10-06"];

      const program = (deny: string[]) =>
        Effect.gen(function* () {
          const group = yield* Anthropic.RbacGroup("Contractors", {});
          const settings = yield* Anthropic.ClaudeCodeGroupSettings("ContractorSettings", {
            group: group.rbacGroupId,
            settings: { permissions: { deny } },
          });
          return { group, settings };
        });

      const created = yield* stack.deploy(program(["Read(./.env)"]));
      expect(created.settings.rbacGroupId).toBe(created.group.rbacGroupId);
      const read = betaOrganizations
        .getClaudeCodeRbacGroupManagedSettings({
          rbac_group_id: created.group.rbacGroupId,
          anthropicBeta,
        })
        .pipe(Anthropic.asAdmin);
      expect((yield* read).settings).toEqual({ permissions: { deny: ["Read(./.env)"] } });

      const plan = yield* stack.plan(program(["Read(./.env)"]));
      expect(plan.resources.ContractorSettings?.action).toBe("noop");

      yield* stack.deploy(program(["Read(./.env)", "Bash(curl:*)"]));
      expect((yield* read).settings).toEqual({
        permissions: { deny: ["Read(./.env)", "Bash(curl:*)"] },
      });

      yield* stack.destroy();
      const gone = yield* read.pipe(
        Effect.as("there"),
        Effect.catchTag("NotFound", () => Effect.succeed("gone")),
      );
      expect(gone).toBe("gone");
    }),
  { tags, timeout: 120_000 },
);

// Claude Code managed settings are a feature this organization does not
// have: the whole list answers `NotFound`.
test.provider.skipIf(!!process.env.ANTHROPIC_TEST_MANAGED_SETTINGS)(
  "an organization without managed settings is answered NotFound",
  () =>
    Effect.gen(function* () {
      const refused = yield* betaOrganizations
        .listClaudeCodeRbacGroupManagedSettings({
          anthropicBeta: ["ce-claude-code-managed-settings-2026-10-06"],
        })
        .pipe(
          Effect.as("listed"),
          Effect.catchTag("NotFound", (error) => Effect.succeed(error._tag)),
          Anthropic.asAdmin,
        );
      expect(refused).toBe("NotFound");
    }),
  { tags, timeout: 60_000 },
);
