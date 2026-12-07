import * as Depot from "@alchemy.run/depot";
import { expect } from "@alchemy.run/test";
import * as Api from "@distilled.cloud/depot/registry";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { enabled, test } from "../setup.ts";

test.provider.skipIf(!enabled)(
  "create an image repository and update its retention policy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const deploy = (keepCount: number) =>
        stack.deploy(
          Effect.gen(function* () {
            const repository = yield* Depot.Registry.Repository("Images", {
              repository: "alchemy-depot-test/images",
            });
            yield* Depot.Registry.RetentionPolicy("Retention", {
              repository: repository.repository,
              keepCount,
            });
            return repository.repository;
          }),
        );
      const repository = yield* deploy(10);
      expect(yield* deploy(20)).toBe(repository);
      const { policy } = yield* Api.getRetentionPolicy({ repository });
      expect(policy?.keepCount).toBe(20);
      yield* stack.destroy();
      const remaining = yield* Api.listRepositories
        .items({ query: repository })
        .pipe(Stream.runCollect);
      expect(remaining.some(({ name }) => name === repository)).toBe(false);
    }),
  { timeout: 90_000 },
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
      const initial = yield* deploy("push", "alchemy-depot-test/token-push");
      const pullRepository = "alchemy-depot-test/token-pull";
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
  { timeout: 90_000 },
);
