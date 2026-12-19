import * as Bunny from "@alchemy.run/bunny";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import { foldkitFixture, foldkitMemo } from "../../Website/Foldkit.ts";
import { devSiteLifecycle, localTags } from "./localSite.ts";
import { assertSiteGone, pullZoneUrl, viaCdn, waitForPage, zoneFiles } from "./site.ts";

// `dev: true` runs the local providers behind the RPC sidecar, like `alchemy dev`.
const { test } = Test.make({ providers: Bunny.providers(), dev: true });

describe("Bunny.Website.Foldkit local", { tags: localTags }, () => {
  test.provider(
    "alchemy dev runs Foldkit's own dev server with no bunny.net resources",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const rootDir = yield* foldkitFixture("spa");
        yield* devSiteLifecycle({
          deploy: stack.deploy(Bunny.Website.Foldkit("Web", { rootDir })),
          destroy: stack.destroy(),
          pages: [
            { path: "/", marker: "Foldkit Fixture" },
            // Vite serves the shell with its HMR client, not a build.
            { path: "/", marker: "/@vite/client" },
            { path: "/foldkit-probe.txt", marker: "FOLDKIT_STATIC_ASSET" },
          ],
        });
      }),
    { timeout: 120_000 },
  );

  // One storage zone and one pull zone: no measurable cost.
  test.provider(
    "Alchemy.remote() deploys the site to bunny.net during dev",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const rootDir = yield* foldkitFixture("spa");
        const site = yield* stack.deploy(
          Bunny.Website.Foldkit("Web", { rootDir, memo: foldkitMemo }).pipe(Alchemy.remote()),
        );
        const url = site.url as string;
        expect(url).toMatch(pullZoneUrl);
        expect(site.server).toBeUndefined();
        const storageZone = site.storageZone!;
        const pullZoneId = site.pullZone!.pullZoneId;

        // Out of band: the build is in the real storage zone.
        expect(yield* zoneFiles(storageZone)).toContain("index.html");
        const home = yield* waitForPage(
          `${url}/`,
          (page) => page.status === 200 && page.body.includes("Foldkit Fixture"),
        );
        expect(viaCdn(home, pullZoneId)).toBe(true);

        // Destroy deletes the live zones (rows stamped `live`).
        yield* stack.destroy();
        yield* assertSiteGone({ pullZoneId, storageZoneId: storageZone.storageZoneId });
      }),
    { timeout: 120_000 },
  );
});
