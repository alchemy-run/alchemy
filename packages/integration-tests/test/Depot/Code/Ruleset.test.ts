import * as Depot from "@alchemy.run/depot";
import { expect } from "@alchemy.run/test";
import * as Api from "@distilled.cloud/depot/code-rulesets";
import * as Effect from "effect/Effect";
import { enabled, test } from "../setup.ts";

test.provider.skipIf(!enabled)(
  "update a ruleset in place and replace it with its repository",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const stage = stack.stage.toLowerCase().replace(/[^a-z0-9-]/g, "-");
      const program = (name: string, repositoryName = `alchemy-depot-ruleset-${stage}`) =>
        Effect.gen(function* () {
          const repository = yield* Depot.Code.Repository("Repository", { name: repositoryName });
          yield* Depot.Code.Ruleset("Generated", { repositoryId: repository.repositoryId });
          return yield* Depot.Code.Ruleset("Main", {
            repositoryId: repository.repositoryId,
            name,
          });
        });
      const created = yield* stack.deploy(program("Initial"));
      const updated = yield* stack.deploy(program("Updated"));
      expect(updated.rulesetId).toBe(created.rulesetId);
      const key = { repositoryId: updated.repositoryId, rulesetId: updated.rulesetId };
      const { ruleset } = yield* Api.getRepositoryRuleset(key);
      expect(ruleset?.name).toBe("Updated");
      const replacement = program("Updated", `alchemy-depot-rule-new-${stage}`);
      const plan = yield* stack.plan(replacement);
      const rulesets = Object.values(plan.resources).filter(
        ({ resource }) => resource.Type === Depot.Code.Ruleset.Type,
      );
      expect(rulesets.find(({ resource }) => resource.LogicalId === "Generated")).toMatchObject({
        action: "replace",
        deleteFirst: false,
      });
      expect(rulesets.find(({ resource }) => resource.LogicalId === "Main")).toMatchObject({
        action: "replace",
        deleteFirst: true,
      });
      const replaced = yield* stack.deploy(replacement);
      const replacementKey = {
        repositoryId: replaced.repositoryId,
        rulesetId: replaced.rulesetId,
      };
      expect(replaced.repositoryId).not.toBe(updated.repositoryId);
      expect(replaced.rulesetId).not.toBe(updated.rulesetId);
      expect((yield* Api.getRepositoryRuleset(replacementKey)).ruleset?.name).toBe("Updated");
      expect((yield* Api.getRepositoryRuleset(key).pipe(Effect.flip))._tag).toBe("DepotNotFound");

      yield* stack.destroy();
      const missing = yield* Api.getRepositoryRuleset(replacementKey).pipe(Effect.flip);
      expect(missing._tag).toBe("DepotNotFound");
    }),
  { tags: ["provider:depot", "live"], timeout: 90_000 },
);
