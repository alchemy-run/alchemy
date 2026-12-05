import * as DaytonaV2 from "@alchemy.run/daytona-v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as regions from "@distilled.cloud/daytona-v2/regions";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: DaytonaV2.providers() });

// Control-plane resources need a user session (DAYTONA_JWT_TOKEN + DAYTONA_PROJECT_ID).
const session = !!process.env.DAYTONA_JWT_TOKEN;
// Bring-your-own regions are a plan entitlement (`byoc_regions`). Set
// DAYTONA_TEST_BYOC_REGIONS=1 on an entitled plan to run the lifecycle; otherwise
// the probe pins the typed rejection.
const byocRegions = !!process.env.DAYTONA_TEST_BYOC_REGIONS;

const find = (orgId: string, regionId: string) =>
  DaytonaV2.withControlPlaneAuth("DaytonaV2.Region.test")(
    regions
      .getOrganizationRegion({ org_id: orgId, region_id: regionId })
      .pipe(Effect.catchTag("NotFound", () => Effect.undefined)),
  );

test.provider.skipIf(!session || !byocRegions)(
  "create a private region with runner registration and proxy tokens, destroy all",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const region = yield* DaytonaV2.Region("Private", { parentRegionId: "us-east" });
          const registration = yield* DaytonaV2.RegionRegistrationToken("RunnerReg", { region });
          const proxy = yield* DaytonaV2.RegionProxyToken("Proxy", { region });
          return { region, registration, proxy };
        }),
      );
      expect((yield* find(created.region.orgId, created.region.regionId))?.id).toBe(
        created.region.regionId,
      );
      yield* stack.destroy();
      expect(yield* find(created.region.orgId, created.region.regionId)).toBeUndefined();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

test.provider.skipIf(!session || byocRegions)(
  "a plan without bring-your-own regions rejects a region with EntitlementRequired",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const refused = yield* stack
        .deploy(DaytonaV2.Region("Private", { parentRegionId: "us-east" }))
        .pipe(Effect.flip);
      expect(refused).toBeInstanceOf(regions.EntitlementRequired);
      yield* stack.destroy();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);
