import * as Depot from "@alchemy.run/depot";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Api from "@distilled.cloud/depot/registry";
import { adopt } from "alchemy/AdoptPolicy";
import * as Output from "alchemy/Output";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { enabled, test } from "../setup.ts";

const Destination =
  Resource<Resource<"Test.DepotDestination", { repository: string }, { repository: string }>>(
    "Test.DepotDestination",
  );
const policies = new Map<string, Api.RetentionPolicy>();
let rejectDelete = false;
const { test: offline } = Test.make({
  providers: Layer.mergeAll(
    Depot.providers().pipe(Layer.provide(Depot.fromToken(Redacted.make("test-token"), "test-org"))),
    Provider.succeed(Destination, {
      reconcile: ({ news }) => Effect.succeed(news),
      delete: () => Effect.void,
    }),
    Layer.succeed(
      FetchHttpClient.Fetch,
      Object.assign(
        async (input: string | URL | Request, init?: RequestInit) => {
          const { pathname } = new URL(input instanceof Request ? input.url : input);
          const { repository, keepCount } = JSON.parse(String(init?.body));
          switch (pathname.split("/").at(-1)) {
            case "GetRetentionPolicy":
              return Response.json({ policy: policies.get(repository) });
            case "UpsertRetentionPolicy": {
              const policy = { repository, keepCount, enabled: true };
              policies.set(repository, policy);
              return Response.json({ policy });
            }
            case "DeleteRetentionPolicy":
              if (rejectDelete) {
                return Response.json(
                  { code: "permission_denied", message: "Forbidden" },
                  { status: 403 },
                );
              }
              policies.delete(repository);
              return Response.json({});
            default:
              throw new Error(`Unexpected Depot request: ${pathname}`);
          }
        },
        { preconnect: () => {} },
      ),
    ),
  ),
});

offline.provider(
  "preserve a retention policy when its late-bound replacement already exists",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const previous = "team/current";
      const next = "team/next";
      const policy = (repository: string | Output.Output<string>) =>
        Depot.Registry.RetentionPolicy("Retention", { repository, keepCount: 20 }).pipe(
          adopt(true),
        );
      yield* stack.deploy(policy(previous));
      policies.set(next, { repository: next, keepCount: 100, enabled: true });

      const refused = yield* stack
        .deploy(
          Effect.gen(function* () {
            const target = yield* Destination("Destination", { repository: next });
            return yield* policy(target.repository);
          }),
        )
        .pipe(Effect.flip);
      expect(refused._tag).toBe("DepotProviderConflict");
      expect(policies.get(previous)?.keepCount).toBe(20);
      expect(policies.get(next)?.keepCount).toBe(100);

      const vacant = "team/vacant";
      const vacantTarget = Destination("VacantDestination", { repository: vacant });
      rejectDelete = true;
      const interrupted = yield* stack
        .deploy(
          Effect.gen(function* () {
            const target = yield* vacantTarget;
            return yield* policy(target.repository);
          }),
        )
        .pipe(
          Effect.ensuring(
            Effect.sync(() => {
              rejectDelete = false;
            }),
          ),
          Effect.flip,
        );
      expect(interrupted._tag).toBe("Forbidden");
      expect(policies.get(previous)?.keepCount).toBe(20);
      expect(policies.has(vacant)).toBe(false);

      yield* stack.deploy(
        Effect.gen(function* () {
          yield* vacantTarget;
          return yield* policy(next);
        }),
      );
      expect(policies.has(previous)).toBe(false);
      expect(policies.get(next)?.keepCount).toBe(20);
      yield* stack.destroy();
    }),
  { tags: ["provider:depot", "unit"] },
);

test.provider.skipIf(!enabled)(
  "move a retention policy without overwriting a foreign destination policy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const group = `alchemy-depot-${stack.stage.toLowerCase().replace(/[^a-z0-9-]/g, "-")}`;
      const repository = `${group}/images`;
      const destination = `${group}/images-new`;
      const deploy = (keepCount: number, move = false) =>
        stack.deploy(
          Effect.gen(function* () {
            yield* Depot.Registry.Repository("Images", { repository });
            yield* Depot.Registry.Repository("Destination", { repository: destination });
            const count = move
              ? Output.map(
                  (yield* Depot.Build.Project("CountSource", {})).projectId,
                  () => keepCount,
                )
              : keepCount;
            return yield* Depot.Registry.RetentionPolicy("Retention", {
              repository: move ? destination : repository,
              keepCount: count,
            });
          }),
        );
      yield* deploy(10);
      expect((yield* deploy(20)).repository).toBe(repository);
      const { policy } = yield* Api.getRetentionPolicy({ repository });
      expect(policy?.keepCount).toBe(20);

      yield* Api.upsertRetentionPolicy({ repository: destination, enabled: true, keepCount: 100 });
      yield* Effect.gen(function* () {
        const refused = yield* deploy(1, true).pipe(Effect.flip);
        expect(refused._tag).toBe("OwnedBySomeoneElse");
        const foreign = yield* Api.getRetentionPolicy({ repository: destination });
        expect(foreign.policy?.keepCount).toBe(100);
        const original = yield* Api.getRetentionPolicy({ repository });
        expect(original.policy?.keepCount).toBe(20);
      }).pipe(
        Effect.ensuring(Api.deleteRetentionPolicy({ repository: destination }).pipe(Effect.orDie)),
      );

      expect((yield* deploy(1, true)).repository).toBe(destination);
      const moved = yield* Api.getRetentionPolicy({ repository: destination });
      expect(moved.policy?.keepCount).toBe(1);
      const previous = yield* Api.getRetentionPolicy({ repository }).pipe(
        Effect.map(({ policy }) => policy?.repository),
        Effect.catchTag("DepotNotFound", () => Effect.undefined),
      );
      expect(previous).not.toBe(repository);

      yield* stack.destroy();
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
