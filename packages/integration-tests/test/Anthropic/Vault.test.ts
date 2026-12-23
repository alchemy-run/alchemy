import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as vaults from "@distilled.cloud/anthropic/unstable/beta_vaults";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: Anthropic.providers() });

const anthropicBeta = ["managed-agents-2026-04-01"];

const vaultExists = (vaultId: string) =>
  vaults.getVault({ vault_id: vaultId, anthropicBeta }).pipe(
    Effect.map((vault) => vault.archived_at === null),
    Effect.catchTag("NotFound", () => Effect.succeed(false)),
  );

test.provider(
  "create, rename, update metadata, and delete a vault",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const vault = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Anthropic.Vault("Team", { metadata: { team: "agents" } });
        }),
      );
      expect(vault.vaultId).toMatch(/^vlt_/);
      expect(vault.metadata).toEqual({ team: "agents" });
      const created = yield* vaults.getVault({ vault_id: vault.vaultId, anthropicBeta });
      expect(created.display_name).toBe(vault.name);
      expect(created.metadata["alchemy::id"]).toBe("Team");
      expect(created.metadata.team).toBe("agents");

      // A new name and metadata update the same vault in place.
      const renamed = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Anthropic.Vault("Team", {
            name: `${stack.stage}-team-vault`,
            metadata: { owner: "infra" },
          });
        }),
      );
      expect(renamed.vaultId).toBe(vault.vaultId);
      const observed = yield* vaults.getVault({ vault_id: vault.vaultId, anthropicBeta });
      expect(observed.display_name).toBe(`${stack.stage}-team-vault`);
      expect(observed.metadata.owner).toBe("infra");
      expect(observed.metadata.team).toBeUndefined();
      expect(observed.metadata["alchemy::id"]).toBe("Team");

      // Unchanged props plan no update.
      const plan = yield* stack.plan(
        Effect.gen(function* () {
          return yield* Anthropic.Vault("Team", {
            name: `${stack.stage}-team-vault`,
            metadata: { owner: "infra" },
          });
        }),
      );
      expect(plan.resources.Team.action).toBe("noop");

      yield* stack.destroy();
      expect(yield* vaultExists(vault.vaultId)).toBe(false);
    }),
  { tags: ["provider:anthropic", "provider:anthropic:vault", "live"], timeout: 120_000 },
);
