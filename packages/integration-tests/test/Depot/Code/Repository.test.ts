import * as Depot from "@alchemy.run/depot";
import { expect } from "@alchemy.run/test";
import * as Api from "@distilled.cloud/depot/code";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import { enabled, test } from "../setup.ts";

test.provider.skipIf(!enabled)(
  "replace a Code repository on rename and keep it when only the initial branch changes",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const stage = stack.stage.toLowerCase().replace(/[^a-z0-9-]/g, "-");
      const deploy = (name?: string, defaultBranch = "main") =>
        stack.deploy(Depot.Code.Repository("App", { name, defaultBranch }));
      const first = yield* deploy();
      const pinned = yield* deploy(first.name);
      expect(pinned.repositoryId).toBe(first.repositoryId);
      expect((yield* deploy()).repositoryId).toBe(first.repositoryId);
      const replacementName = `alchemy-depot-replacement-${stage}`;
      const second = yield* deploy(replacementName);
      expect(second.repositoryId).not.toBe(first.repositoryId);
      const fetched = yield* Api.getRepository({ repositoryId: second.repositoryId });
      expect(fetched.repository?.defaultBranch).toBe("main");
      const replaced = yield* Api.getRepository({ repositoryId: first.repositoryId }).pipe(
        Effect.flip,
      );
      expect(replaced._tag).toBe("DepotNotFound");

      const third = yield* deploy(replacementName, "release");
      expect(third.repositoryId).toBe(second.repositoryId);
      const repository = yield* Api.getRepository({ repositoryId: third.repositoryId });
      expect(repository.repository?.defaultBranch).toBe("main");

      const unresolvedName = Effect.gen(function* () {
        const source = yield* Depot.Build.Project("NameSource", {});
        return yield* Depot.Code.Repository("App", {
          name: Output.map(source.projectId, () => replacementName),
          defaultBranch: "release",
        });
      });
      const refused = yield* stack.deploy(unresolvedName).pipe(Effect.flip);
      expect(refused._tag).toBe("DepotProviderConflict");
      expect((yield* stack.deploy(unresolvedName)).repositoryId).toBe(third.repositoryId);

      yield* stack.destroy();
      const missing = yield* Api.getRepository({ repositoryId: third.repositoryId }).pipe(
        Effect.flip,
      );
      expect(missing._tag).toBe("DepotNotFound");
    }),
  { tags: ["provider:depot", "live"], timeout: 90_000 },
);
