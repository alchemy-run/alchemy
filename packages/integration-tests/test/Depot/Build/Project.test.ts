import * as Depot from "@alchemy.run/depot";
import { expect } from "@alchemy.run/test";
import * as Api from "@distilled.cloud/depot/projects";
import { createHostRuntimeContext } from "alchemy/Runtime/Process";
import { RuntimeContext, unpackEnvValue } from "alchemy/RuntimeContext";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { enabled, test } from "../setup.ts";

test.provider.skipIf(!enabled)(
  "create, update, and delete a Depot build project and move its token and trust policy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const host = createHostRuntimeContext("Test.Depot")("Depot");
      let env: Record<string, string> = {};
      const runtime = Layer.succeed(RuntimeContext, {
        ...host,
        get: <T>(key: string) => Effect.sync(() => unpackEnvValue<T>(env[key])),
      });
      const listBuilds =
        yield* Deferred.make<Effect.Success<ReturnType<typeof Depot.Build.ListBuilds>>>();
      const deploy = (name: string, description: string, move = false) =>
        stack.deploy(
          Effect.gen(function* () {
            const project = yield* Depot.Build.Project("Images", { name });
            const target = move ? yield* Depot.Build.Project("Second", {}) : project;
            const token = yield* Depot.Build.ProjectToken("BuildClient", {
              projectId: target.projectId,
              description,
            });
            const trust = yield* Depot.Build.TrustPolicy("BuildFromCI", {
              projectId: target.projectId,
              source: {
                provider: "github",
                owner: process.env.DEPOT_TEST_GITHUB_OWNER ?? "alchemy-test",
                repository: process.env.DEPOT_TEST_GITHUB_REPOSITORY ?? "depot-fixture",
              },
            });
            const client = yield* Depot.Build.ListBuilds(project.projectId).pipe(
              Effect.provide(Depot.Build.ListBuildsHttp),
              Effect.provide(runtime),
            );
            yield* Deferred.succeed(listBuilds, client);
            return {
              projectId: project.projectId,
              targetId: target.projectId,
              tokenId: token.tokenId,
              trustPolicyId: trust.trustPolicyId,
              env: host.env,
            };
          }),
        );
      const name = `alchemy-depot-project-${stack.stage}`;
      const ids = yield* deploy(name, "Initial test token");
      const initial = yield* Api.getProject({ projectId: ids.projectId });
      expect(initial.project?.name).toBe(name);
      // Simulate an interrupted update that set limits before its response was lost.
      const seeded = yield* Api.updateProject({
        projectId: ids.projectId,
        buildTimeoutMinutes: { value: 5 },
        maxConcurrentBuilds: { value: 2 },
      });
      expect(seeded.project?.buildTimeoutMinutes).toBe(5);
      expect(seeded.project?.maxConcurrentBuilds).toBe(2);

      const renamed = `alchemy-depot-renamed-${stack.stage}`;
      const updated = yield* deploy(renamed, "Updated test token");
      expect(updated).toEqual(ids);
      const fetched = yield* Api.getProject({ projectId: ids.projectId });
      expect(fetched.project?.name).toBe(renamed);
      expect(fetched.project?.buildTimeoutMinutes).toBeUndefined();
      expect(fetched.project?.maxConcurrentBuilds).toBeUndefined();
      const tokens = yield* Api.listTokens
        .items({ projectId: ids.projectId })
        .pipe(Stream.runCollect);
      expect(tokens.find(({ tokenId }) => tokenId === ids.tokenId)?.description).toContain(
        "Updated test token",
      );
      env = updated.env;
      const client = yield* Deferred.await(listBuilds);
      const page = yield* client({ pageSize: 1 }).pipe(Effect.provide(runtime));
      expect(page.builds).toEqual([]);

      const moved = yield* deploy(renamed, "Moved test token", true);
      expect(moved.projectId).toBe(ids.projectId);
      expect(moved.targetId).not.toBe(ids.projectId);
      expect(moved.tokenId).not.toBe(ids.tokenId);
      expect(moved.trustPolicyId).not.toBe(ids.trustPolicyId);
      const oldTokens = yield* Api.listTokens
        .items({ projectId: ids.projectId })
        .pipe(Stream.runCollect);
      const oldTrust = yield* Api.listTrustPolicies
        .items({ projectId: ids.projectId })
        .pipe(Stream.runCollect);
      expect(oldTokens.some(({ tokenId }) => tokenId === ids.tokenId)).toBe(false);
      expect(oldTrust.some(({ trustPolicyId }) => trustPolicyId === ids.trustPolicyId)).toBe(false);
      const newTokens = yield* Api.listTokens
        .items({ projectId: moved.targetId })
        .pipe(Stream.runCollect);
      const newTrust = yield* Api.listTrustPolicies
        .items({ projectId: moved.targetId })
        .pipe(Stream.runCollect);
      expect(newTokens.some(({ tokenId }) => tokenId === moved.tokenId)).toBe(true);
      expect(newTrust.some(({ trustPolicyId }) => trustPolicyId === moved.trustPolicyId)).toBe(
        true,
      );

      yield* stack.destroy();
      const missing = yield* Api.getProject({ projectId: ids.projectId }).pipe(Effect.flip);
      expect(missing._tag).toBe("DepotNotFound");
    }),
  { tags: ["provider:depot", "live"], timeout: 90_000 },
);
