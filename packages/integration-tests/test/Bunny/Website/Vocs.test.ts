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

/** The Vocs fixture shared with the Azure suite: two MDX pages and `public/hello.txt`. */
const fixtureDir = pathe.resolve(import.meta.dirname, "../../Azure/Website/fixtures/vocs-app");
const fixtureEntries = [
  ".gitignore",
  "package.json",
  "tsconfig.json",
  "vocs.config.ts",
  "src",
  "public",
];
const memo = { include: ["src/**", "public/**", "package.json", "vocs.config.ts"] };

/** A clone of the fixture; `fullStatic` adds the render strategy a bunny.net site needs. */
const clone = (prefix: string, fullStatic: boolean) =>
  Effect.gen(function* () {
    const rootDir = yield* cloneFixture(fixtureDir, { prefix, tempRoot, entries: fixtureEntries });
    if (fullStatic) {
      const fs = yield* FileSystem.FileSystem;
      const config = yield* fs.readFileString(`${rootDir}/vocs.config.ts`);
      expect(config).toContain("defineConfig({");
      yield* fs.writeFileString(
        `${rootDir}/vocs.config.ts`,
        config.replace("defineConfig({", 'defineConfig({\n  renderStrategy: "full-static",'),
      );
    }
    return rootDir;
  });

describe("Bunny.Website.Vocs", { tags }, () => {
  // One storage zone, one pull zone, 13 MB uploaded once and a few dozen
  // requests: no measurable cost.
  test.provider(
    "prerendered docs on a storage zone behind a pull zone: deploy, redeploy purges, destroy",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const rootDir = yield* clone("alchemy-vocs-bunny-", true);
        const program = Effect.gen(function* () {
          return yield* Bunny.Website.Vocs("Docs", { rootDir, memo });
        });

        const site = yield* stack.deploy(program);
        const url = site.url as string;
        expect(url).toMatch(pullZoneUrl);
        // Assets-only: no Edge Script.
        expect(site.server).toBeUndefined();
        const storageZone = site.storageZone!;
        const pullZoneId = site.pullZone!.pullZoneId;

        // Out of band: the zone holds the prerendered pages and nothing of
        // the Node target; the pull zone has no middleware script.
        const root = yield* zoneFiles(storageZone);
        expect(root).toContain("index.html");
        expect(root).toContain("guide");
        expect(root).toContain("404.html");
        expect(root).toContain("hello.txt");
        expect(root.filter((name) => /^serve-|^server$/.test(name))).toEqual([]);
        const zone = yield* core.getPullZone({ id: pullZoneId });
        expect(zone.StorageZoneId).toBe(storageZone.storageZoneId);
        expect(zone.MiddlewareScriptId ?? 0).toBe(0);

        // Pages, through the CDN, with and without a trailing slash.
        const home = yield* waitForPage(
          `${url}/`,
          (page) => page.status === 200 && page.body.includes("VOCS_AZURE_PAGE_MARKER"),
        );
        expect(viaCdn(home, pullZoneId)).toBe(true);
        expect(home.body).toContain("Vocs Azure Fixture");
        expect(home.headers["cache-control"]).toBe("public, max-age=0");
        for (const path of ["/guide", "/guide/"]) {
          const guide = yield* waitForPage(`${url}${path}`, (page) => page.status === 200);
          expect(guide.body).toContain("VOCS_AZURE_GUIDE_MARKER");
        }
        // The RSC payload a client-side navigation asks for is a stored file.
        const rsc = yield* fetchPage(`${url}/RSC/R/guide.txt`);
        expect(rsc.status).toBe(200);
        expect(rsc.body).toContain("VOCS_AZURE_GUIDE_MARKER");

        // `public/` files and llms.txt; content-hashed assets are kept for a year.
        const hello = yield* waitForPage(`${url}/hello.txt`, (page) => page.status === 200);
        expect(hello.body).toContain("vocs-azure-public-marker");
        expect((yield* fetchPage(`${url}/llms.txt`)).body).toContain("Vocs Azure Fixture");
        const script = /(?:src|href)="(\/assets\/[^"]+\.js)"/.exec(home.body)?.[1];
        expect(script).toMatch(/^\/assets\/.+\.js$/);
        const asset = yield* waitForPage(
          `${url}${script}`,
          (page) =>
            page.status === 200 && page.headers["cache-control"] === "public, max-age=31536000",
        );
        expect(asset.headers["content-type"]).toMatch(/javascript/);
        // A path with no page: Vocs' own 404 page, with a real 404.
        const missing = yield* fetchPage(`${url}/no-such-page`);
        expect(missing.status).toBe(404);
        expect(missing.headers["content-type"]).toContain("text/html");

        // Redeploy: an edited page is live, and a deleted file is gone from
        // storage and from the edge.
        const fs = yield* FileSystem.FileSystem;
        const guidePath = `${rootDir}/src/pages/guide.mdx`;
        const source = yield* fs.readFileString(guidePath);
        yield* fs.writeFileString(
          guidePath,
          source.replace("VOCS_AZURE_GUIDE_MARKER", "VOCS_BUNNY_REDEPLOY"),
        );
        yield* fs.remove(`${rootDir}/public/hello.txt`);
        const updated = yield* stack.deploy(program);
        expect(updated.url).toBe(url);
        expect(updated.assets!.uploaded).toContain("guide/index.html");
        expect(updated.assets!.deleted).toContain("hello.txt");
        expect(updated.assets!.purged).toBe("all");
        expect(yield* zoneFiles(storageZone)).not.toContain("hello.txt");
        yield* waitForPage(`${url}/guide`, (page) => page.body.includes("VOCS_BUNNY_REDEPLOY"));
        yield* waitForPage(`${url}/hello.txt`, (page) => page.status === 404);

        yield* stack.destroy();
        yield* assertSiteGone({ pullZoneId, storageZoneId: storageZone.storageZoneId });
      }),
    { timeout: 180_000 },
  );

  // Builds only: the deploy stops before any bunny.net file is uploaded.
  test.provider(
    "a Vocs site that renders on request is refused with the reason",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const rootDir = yield* clone("alchemy-vocs-bunny-dynamic-", false);
        const failure = yield* stack
          .deploy(
            Effect.gen(function* () {
              return yield* Bunny.Website.Vocs("Docs", { rootDir, memo });
            }),
          )
          .pipe(Effect.flip);
        // The build child prints the reason (`renderStrategy: "full-static"`);
        // the deploy fails on the build, before any file is uploaded.
        expect(String(failure)).toContain("vocs/bunny build failed");

        yield* stack.destroy();
      }),
    { timeout: 120_000 },
  );
});
