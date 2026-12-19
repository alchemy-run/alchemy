import * as Bunny from "@alchemy.run/bunny";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as pathe from "pathe";
import { cloneFixture } from "../../Cloudflare/Utils/Fixture.ts";
import {
  assertSiteGone,
  fetchPage,
  pullZoneUrl,
  tags,
  tempRoot,
  viaCdn,
  waitForPage,
  zoneFiles,
} from "./site.ts";

const { test } = Test.make({ providers: Bunny.providers() });

/** The Vite SPA fixture shared with the Cloudflare and Azure suites. */
const fixtureDir = pathe.resolve(import.meta.dirname, "../../Cloudflare/Website/vite-spa-fixture");

describe("Bunny.Website.Vite", { tags }, () => {
  // One storage zone, one pull zone, a few KB: no measurable cost; ~60 s.
  test.provider(
    "Vite SPA on a storage zone behind a pull zone: deploy, deep link, redeploy purges, destroy",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const rootDir = yield* cloneFixture(fixtureDir, {
          prefix: "alchemy-vite-bunny-",
          tempRoot,
          entries: ["index.html", "package.json", "src"],
        });
        const program = Effect.gen(function* () {
          return yield* Bunny.Website.Vite("Web", {
            rootDir,
            memo: { include: ["index.html", "src/**", "package.json"] },
          });
        });

        const site = yield* stack.deploy(program);
        const url = site.url as string;
        expect(url).toMatch(pullZoneUrl);
        // Assets-only: no Edge Script.
        expect(site.server).toBeUndefined();
        expect(site.assets!.fileCount).toBeGreaterThan(1);
        expect(site.assets!.purged).toEqual([]);

        // Out of band: the zone holds the client directory and nothing of
        // the Node target; the pull zone has no middleware script.
        const storageZone = site.storageZone!;
        const pullZoneId = site.pullZone!.pullZoneId;
        const root = yield* zoneFiles(storageZone);
        expect(root).toContain("index.html");
        expect(root).toContain("assets");
        expect(root).not.toContain("serve-node.mjs");
        const zone = yield* core.getPullZone({ id: pullZoneId });
        expect(zone.StorageZoneId).toBe(storageZone.storageZoneId);
        expect(zone.MiddlewareScriptId ?? 0).toBe(0);

        // Through the CDN.
        const home = yield* waitForPage(
          `${url}/`,
          (page) => page.status === 200 && page.body.includes("Vite SPA fixture"),
        );
        expect(viaCdn(home, pullZoneId)).toBe(true);
        expect(home.headers["content-type"]).toContain("text/html");
        expect(home.headers["cache-control"]).toBe("public, max-age=0");
        const script = home.body.match(/<script[^>]+src="([^"]+)"/);
        expect(script).not.toBeNull();
        expect(script![1]).toMatch(/^\/assets\//);
        // Content-hashed: browsers keep it for a year.
        const javascript = yield* waitForPage(
          new URL(script![1]!, `${url}/`).href,
          (page) =>
            page.status === 200 && page.headers["cache-control"] === "public, max-age=31536000",
        );
        expect(viaCdn(javascript, pullZoneId)).toBe(true);
        expect(javascript.headers["content-type"]).toMatch(/javascript/);
        // SPA deep link: the zone answers it with the shell and a 200.
        const deepLink = yield* waitForPage(
          `${url}/missing/client-route`,
          (page) => page.status === 200,
        );
        expect(deepLink.body).toContain("Vite SPA fixture");
        expect(viaCdn(deepLink, pullZoneId)).toBe(true);
        // A missing file is still a 404.
        expect((yield* fetchPage(`${url}/assets/missing.js`)).status).toBe(404);

        // Change the shell: the redeploy uploads it and purges the zone, so
        // the deep link cached above serves the new shell too.
        const fs = yield* FileSystem.FileSystem;
        const indexPath = `${rootDir}/index.html`;
        const html = yield* fs.readFileString(indexPath);
        yield* fs.writeFileString(
          indexPath,
          html.replace("<body>", "<body><!-- BUNNY_REDEPLOY -->"),
        );
        const updated = yield* stack.deploy(program);
        expect(updated.url).toBe(url);
        expect(updated.assets!.uploaded).toEqual(["index.html"]);
        expect(updated.assets!.deleted).toEqual([]);
        expect(updated.assets!.purged).toBe("all");
        yield* waitForPage(`${url}/`, (page) => page.body.includes("BUNNY_REDEPLOY"));
        yield* waitForPage(`${url}/missing/client-route`, (page) =>
          page.body.includes("BUNNY_REDEPLOY"),
        );

        yield* stack.destroy();
        yield* assertSiteGone({ pullZoneId, storageZoneId: storageZone.storageZoneId });
      }),
    { timeout: 120_000 },
  );
});
