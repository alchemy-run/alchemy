import {
  createFlyAppName,
  createFlyResourceName,
  createFlyVolumeName,
  matchesAlchemyPhysicalName,
} from "@alchemy.run/fly/Metadata";
import { describe, expect, it } from "@alchemy.run/test";
import { ResourceContext } from "alchemy/ResourceContext";
import { Stack } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

const unitTags = ["unit", "provider:fly"];

const withNameContext = (stackName: string, stage: string, id: string, instanceId: string) =>
  Layer.mergeAll(
    Layer.succeed(Stack, {
      name: stackName,
      stage,
      resources: {},
      bindings: {},
      actions: {},
    }),
    Layer.succeed(Stage, stage),
    Layer.succeed(ResourceContext, {
      logicalId: id,
      fqn: id,
      instanceId,
      type: "Fly.App",
    }),
  );

describe("Fly metadata physical-name matching", () => {
  it.effect(
    "rejects plain English hyphenated and underscored names",
    () =>
      Effect.sync(() => {
        for (const name of [
          undefined,
          "",
          "my-database",
          "prod-frontend",
          "app-analytics",
          "my-app-production",
          "acme-web-prod-database",
          "my-app-staging-environment",
          "app-prod-v2-authentication",
          "prod-frontend-application-main",
          "my-production-web-application-running-in-virginia-region-online",
          "prod_primary_database",
          "my_volume_data",
          "my-app_mixed-abcdefghijklmnop",
          "a-b-c-analytics",
          "a_b_c_123456789012345678901234567890",
        ]) {
          expect(matchesAlchemyPhysicalName(name)).toBe(false);
        }
      }),
    { tags: unitTags },
  );

  it.effect(
    "accepts untruncated, truncated, scoped, and non-letter-prefixed Alchemy physical names",
    () =>
      Effect.gen(function* () {
        const instanceIds = [
          "0123456789abcdef0123456789abcdef",
          "fedcba9876543210fedcba9876543210",
          "00000000000000000000000000000000",
        ];
        const cases: Array<[string, string, string]> = [
          ["app", "dev", "Site"],
          ["my-stack", "staging", "PrimaryApi"],
          ["1stack", "prod", "Worker"],
          ["1", "345678901", "2"],
          ["@myorg/web", "dev", "Site"],
          ["@scope/api", "prod", "Gateway"],
          ["@a/b", "dev", "Site"],
          ["-myorg", "dev", "Site"],
          ["_myorg", "prod", "Database"],
          ["very-long-application-stack-name", "production-east", "CustomerGatewayService"],
          ["12345-long-digit-stack", "production-west-cluster", "VeryLongResourceIdentifier"],
          ["a--b", "c--d", "data/mount/path"],
        ];
        for (const instanceId of instanceIds) {
          for (const [stackName, stage, id] of cases) {
            const ctx = withNameContext(stackName, stage, id, instanceId);
            const appName = yield* createFlyAppName(id).pipe(Effect.provide(ctx));
            const resourceName = yield* createFlyResourceName(id).pipe(Effect.provide(ctx));
            const volumeName = yield* createFlyVolumeName(id).pipe(Effect.provide(ctx));
            expect(matchesAlchemyPhysicalName(appName)).toBe(true);
            expect(matchesAlchemyPhysicalName(resourceName)).toBe(true);
            expect(matchesAlchemyPhysicalName(volumeName)).toBe(true);
          }
        }
      }),
    { tags: unitTags },
  );
});
