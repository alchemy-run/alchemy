import * as Depot from "@alchemy.run/depot";
import { expect } from "@alchemy.run/test";
import * as Api from "@distilled.cloud/depot/projects";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { enabled, runtime, test } from "../setup.ts";

test.provider.skipIf(!enabled)(
  "create, update, and delete a Depot build project and its project token",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const deploy = (name: string, description: string) =>
        stack.deploy(
          Effect.gen(function* () {
            const project = yield* Depot.Build.Project("Images", { name });
            const token = yield* Depot.Build.ProjectToken("BuildClient", {
              projectId: project.projectId,
              description,
            });
            return { projectId: project.projectId, tokenId: token.tokenId };
          }),
        );
      const ids = yield* deploy("alchemy-depot-project-test", "Initial test token");
      const updated = yield* deploy("alchemy-depot-project-renamed", "Updated test token");
      expect(updated).toEqual(ids);
      const fetched = yield* Api.getProject({ projectId: ids.projectId });
      expect(fetched.project?.name).toBe("alchemy-depot-project-renamed");
      const tokens = yield* Api.listTokens
        .items({ projectId: ids.projectId })
        .pipe(Stream.runCollect);
      expect(tokens.find(({ tokenId }) => tokenId === ids.tokenId)?.description).toContain(
        "Updated test token",
      );
      const page = yield* Effect.gen(function* () {
        const listBuilds = yield* Depot.Build.ListBuilds(ids.projectId);
        return yield* listBuilds({ pageSize: 1 });
      }).pipe(Effect.provide(Depot.Build.ListBuildsHttp), Effect.provide(runtime));
      expect(page.builds).toEqual([]);

      yield* stack.destroy();
      const missing = yield* Api.getProject({ projectId: ids.projectId }).pipe(Effect.flip);
      expect(missing._tag).toBe("DepotNotFound");
    }),
  { timeout: 90_000 },
);
