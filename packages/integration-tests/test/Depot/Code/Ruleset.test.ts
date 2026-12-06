import * as Depot from "@alchemy.run/depot";
import { expect } from "@alchemy.run/test";
import * as Api from "@distilled.cloud/depot/code-rulesets";
import * as Effect from "effect/Effect";
import { enabled, test } from "../setup.ts";

test.provider.skipIf(!enabled)(
  "update a repository ruleset in place",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const deploy = (name: string) =>
        stack.deploy(
          Effect.gen(function* () {
            const repository = yield* Depot.Code.Repository("Repository", {});
            return yield* Depot.Code.Ruleset("Main", {
              repositoryId: repository.repositoryId,
              name,
            });
          }),
        );
      const created = yield* deploy("Initial");
      const updated = yield* deploy("Updated");
      expect(updated.rulesetId).toBe(created.rulesetId);
      const key = { repositoryId: updated.repositoryId, rulesetId: updated.rulesetId };
      const { ruleset } = yield* Api.getRepositoryRuleset(key);
      expect(ruleset?.name).toBe("Updated");
      yield* stack.destroy();
      const missing = yield* Api.getRepositoryRuleset(key).pipe(Effect.flip);
      expect(missing._tag).toBe("DepotNotFound");
    }),
  { timeout: 90_000 },
);
