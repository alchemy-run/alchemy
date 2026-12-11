import * as Depot from "@alchemy.run/depot";
import { expect } from "@alchemy.run/test";
import * as Api from "@distilled.cloud/depot/registry";
import { adopt } from "alchemy/AdoptPolicy";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { enabled, test } from "../setup.ts";

test.provider.skipIf(!enabled)(
  "move a retention policy to a late-bound destination with explicit adoption",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const group = `alchemy-depot-${stack.stage.toLowerCase().replace(/[^a-z0-9-]/g, "-")}`;
      const repository = `${group}/images`;
      const destination = `${group}/images-new`;
      const deploy = (target: string, keepCount: number, adoptDestination = false) =>
        stack.deploy(
          Effect.gen(function* () {
            yield* Depot.Registry.Repository("Images", { repository });
            yield* Depot.Registry.Repository("Destination", { repository: destination });
            const name = adoptDestination
              ? Output.map(
                  (yield* Depot.Build.Project("DestinationSource", {})).projectId,
                  () => target,
                )
              : target;
            return yield* Depot.Registry.RetentionPolicy("Retention", {
              repository: name,
              keepCount,
            }).pipe(adopt(adoptDestination));
          }),
        );
      yield* deploy(repository, 10);
      expect((yield* deploy(repository, 20)).repository).toBe(repository);
      const { policy } = yield* Api.getRetentionPolicy({ repository });
      expect(policy?.keepCount).toBe(20);

      yield* Api.upsertRetentionPolicy({ repository: destination, enabled: true, keepCount: 100 });
      yield* Effect.gen(function* () {
        const refused = yield* deploy(destination, 1).pipe(Effect.flip);
        expect(refused._tag).toBe("OwnedBySomeoneElse");
        const foreign = yield* Api.getRetentionPolicy({ repository: destination });
        expect(foreign.policy?.keepCount).toBe(100);
        const original = yield* Api.getRetentionPolicy({ repository });
        expect(original.policy?.keepCount).toBe(20);

        expect((yield* deploy(destination, 1, true)).repository).toBe(destination);
        const moved = yield* Api.getRetentionPolicy({ repository: destination });
        expect(moved.policy?.keepCount).toBe(1);
        const previous = yield* Api.getRetentionPolicy({ repository }).pipe(
          Effect.map(({ policy }) => policy?.repository),
          Effect.catchTag("DepotNotFound", () => Effect.undefined),
        );
        expect(previous).not.toBe(repository);
        yield* stack.destroy();
      }).pipe(
        Effect.ensuring(
          Api.deleteRetentionPolicy({ repository: destination }).pipe(
            Effect.catchTag("DepotNotFound", () => Effect.void),
            Effect.orDie,
          ),
        ),
      );

      const remaining = yield* Api.listRepositories
        .items({ query: repository })
        .pipe(Stream.runCollect);
      expect(remaining.some(({ name }) => name === repository)).toBe(false);
    }),
  { tags: ["provider:depot", "live"], timeout: 90_000 },
);

// Depot must enable registry access-token creation through the organization API.
test.provider.skipIf(!enabled || process.env.DEPOT_TEST_REGISTRY_TOKENS !== "1")(
  "replace a registry access token when its permission and repository change",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const deploy = (permission: "pull" | "push", repository: string) =>
        stack.deploy(
          Effect.gen(function* () {
            const images = yield* Depot.Registry.Repository("Images", { repository });
            return yield* Depot.Registry.AccessToken("RegistryClient", {
              permission,
              repositoryScopes: [images.repository],
            });
          }),
        );
      const initial = yield* deploy(
        "push",
        `alchemy-depot-${stack.stage.toLowerCase().replace(/[^a-z0-9-]/g, "-")}/token-push`,
      );
      const pullRepository = `alchemy-depot-${stack.stage.toLowerCase().replace(/[^a-z0-9-]/g, "-")}/token-pull`;
      const updated = yield* deploy("pull", pullRepository);
      expect(updated.tokenId).not.toBe(initial.tokenId);
      const tokens = yield* Api.listTokens.items({}).pipe(Stream.runCollect);
      const token = tokens.find(({ id }) => id === updated.tokenId);
      expect(token?.repositoryScopes).toEqual([pullRepository]);
      expect(token?.permission).toBe("REGISTRY_ACCESS_TOKEN_PERMISSION_PULL");
      expect(tokens.some(({ id, revokedAt }) => id === initial.tokenId && !revokedAt)).toBe(false);

      yield* stack.destroy();
      const remaining = yield* Api.listTokens.items({}).pipe(Stream.runCollect);
      expect(remaining.some(({ id, revokedAt }) => id === updated.tokenId && !revokedAt)).toBe(
        false,
      );
    }),
  { tags: ["provider:depot", "live"], timeout: 90_000 },
);
