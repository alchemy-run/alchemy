import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as regions from "@distilled.cloud/daytona/v2/regions";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: DaytonaV2.providers() });
const cp = DaytonaV2.withControlPlaneAuth("DaytonaV2.Region.test");

// Control-plane resources need a user session: sign the profile in with
// `alchemy profile edit --profile testing --add DaytonaV2`.
// Bring-your-own regions are a plan entitlement (`byoc_regions`). Set
// DAYTONA_TEST_BYOC_REGIONS=1 on an entitled plan to run the lifecycle; otherwise
// the probe pins the typed rejection.
const byocRegions = !!process.env.DAYTONA_TEST_BYOC_REGIONS;

/** The one parent region `listParentRegions` offers on this deployment. */
const PARENT = "us-east";

const find = (orgId: string, regionId: string) =>
  cp(
    regions
      .getOrganizationRegion({ org_id: orgId, region_id: regionId })
      .pipe(Effect.catchTag("NotFound", () => Effect.undefined)),
  );

const registrationTokens = (orgId: string, regionId: string) =>
  cp(
    regions.listRegionRegistrationTokens
      .items({ org_id: orgId, region_id: regionId })
      .pipe(Stream.runCollect),
  ).pipe(Effect.map((all) => Array.from(all, (t) => t.id)));

const proxyTokens = (orgId: string, regionId: string) =>
  cp(
    regions.listRegionProxyTokens
      .items({ org_id: orgId, region_id: regionId })
      .pipe(Stream.runCollect),
  ).pipe(Effect.map((all) => Array.from(all, (t) => t.id)));

/** A deterministic display name, unique per stage. */
const named = (stage: string, what: string) =>
  `alchemy-${stage.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${what}`;

const app = (opts: { regionName?: string; maxUses: number; proxyName?: string }) =>
  Effect.gen(function* () {
    const region = yield* DaytonaV2.Region("Private", {
      name: opts.regionName,
      parentRegionId: PARENT,
    });
    const registration = yield* DaytonaV2.RegionRegistrationToken("RunnerReg", {
      region,
      maxUses: opts.maxUses,
      expiresIn: "1 day",
    });
    const proxy = yield* DaytonaV2.RegionProxyToken("Proxy", {
      region,
      name: opts.proxyName,
      noExpiry: true,
    });
    return { region, registration, proxy };
  });

test.provider.skipIf(!byocRegions)(
  "create a private region with runner registration and proxy tokens, rename it in place, rotate the tokens, destroy all",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(app({ maxUses: 5 }));
      const { region, registration, proxy } = created;
      const observed = yield* find(region.orgId, region.regionId);
      expect(observed?.id).toBe(region.regionId);
      expect(observed?.parent_region_id).toBe(PARENT);
      expect(registration.regionId).toBe(region.regionId);
      expect(registration.maxUses).toBe(5);
      expect(Redacted.value(registration.token).length).toBeGreaterThan(0);
      expect(Redacted.value(proxy.token).length).toBeGreaterThan(0);
      expect(proxy.expiresAt).toBeUndefined();
      expect(yield* registrationTokens(region.orgId, region.regionId)).toContain(
        registration.tokenId,
      );
      expect(yield* proxyTokens(region.orgId, region.regionId)).toContain(proxy.tokenId);

      // A region's name updates in place; a token's settings are fixed, so
      // changing them issues a new token and revokes the old one.
      const regionName = named(stack.stage, "region");
      const proxyName = named(stack.stage, "proxy");
      const rotated = yield* stack.deploy(app({ regionName, maxUses: 10, proxyName }));
      expect(rotated.region.regionId).toBe(region.regionId);
      expect((yield* find(region.orgId, region.regionId))?.name).toBe(regionName);
      expect(rotated.registration.tokenId).not.toBe(registration.tokenId);
      expect(rotated.registration.maxUses).toBe(10);
      expect(rotated.proxy.tokenId).not.toBe(proxy.tokenId);
      expect(rotated.proxy.name).toBe(proxyName);
      expect(yield* registrationTokens(region.orgId, region.regionId)).toEqual([
        rotated.registration.tokenId,
      ]);
      expect(yield* proxyTokens(region.orgId, region.regionId)).toEqual([rotated.proxy.tokenId]);

      yield* stack.destroy();
      expect(yield* find(region.orgId, region.regionId)).toBeUndefined();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

test.provider.skipIf(byocRegions)(
  "a plan without bring-your-own regions rejects a region with EntitlementRequired",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const refused = yield* stack
        .deploy(DaytonaV2.Region("Private", { parentRegionId: PARENT }))
        .pipe(Effect.flip);
      expect(refused).toBeInstanceOf(regions.EntitlementRequired);
      expect(refused).toMatchObject({ entitlement: "byoc_regions" });
      yield* stack.destroy();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);
