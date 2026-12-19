import * as Bunny from "@alchemy.run/bunny";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import * as scripting from "@distilled.cloud/bunny/scripting";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as pathe from "pathe";
import { cloneFixture } from "../../Cloudflare/Utils/Fixture.ts";
import {
  assertSiteGone,
  fetchPage,
  pullZoneUrl,
  scriptLog,
  tags,
  tempRoot,
  viaCdn,
  waitForPage,
  zoneFiles,
} from "./site.ts";

const { test } = Test.make({ providers: Bunny.providers() });

/** The Astro fixture shared with the AWS suite: on-demand `/`, `/api/hello`, a prerendered page, `robots.txt`. */
const fixtureDir = pathe.resolve(import.meta.dirname, "../../AWS/Website/fixtures/astro-app");
const fixtureEntries = [".gitignore", "package.json", "astro.config.mjs", "src", "public"];
const memo = { include: ["src/**", "public/**", "package.json", "astro.config.mjs"] };

const clone = (prefix: string) =>
  cloneFixture(fixtureDir, { prefix, tempRoot, entries: fixtureEntries });

/** What the middleware sets on a stored file that is not content-hashed. */
const STORED = "public, max-age=0, s-maxage=31536000, must-revalidate";

describe("Bunny.Website.Astro", { tags }, () => {
  // One storage zone, one pull zone, one Edge Script and a few dozen
  // requests: no measurable cost; ~70 s.
  test.provider(
    "server build: pages render in the Edge Script, files come from storage, redeploy, destroy",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const rootDir = yield* clone("alchemy-astro-bunny-ssr-");
        const program = Effect.gen(function* () {
          return yield* Bunny.Website.Astro("Web", {
            rootDir,
            memo,
            env: { GREETING: "hello" },
          });
        });

        const site = yield* stack.deploy(program);
        const url = site.url as string;
        expect(url).toMatch(pullZoneUrl);
        const host = new URL(url).host;
        const storageZone = site.storageZone!;
        const pullZoneId = site.pullZone!.pullZoneId;
        const scriptId = site.server!.scriptId;
        expect(site.server!.scriptType).toBe("middleware");

        // Out of band: the pull zone serves the storage zone and runs the
        // script; the zone holds the client directory, no server file; the
        // script is one file within bunny.net's 10 MB.
        const zone = yield* core.getPullZone({ id: pullZoneId });
        expect(zone.StorageZoneId).toBe(storageZone.storageZoneId);
        expect(zone.MiddlewareScriptId).toBe(scriptId);
        const root = yield* zoneFiles(storageZone);
        expect(root).toContain("robots.txt");
        expect(root).toContain("prerendered");
        expect(root.filter((name) => /^serve-|^entry\.|^server$/.test(name))).toEqual([]);
        const code = (yield* scripting.getEdgeScriptCode({ id: scriptId })).Code ?? "";
        expect(code).toContain("onOriginRequest");
        expect(code.length).toBeLessThan(10 * 1024 * 1024);
        yield* Effect.logInfo(`Astro server bundle: ${code.length} bytes`);

        // `/` renders on demand in the script, which sees the viewer's host.
        const home = yield* waitForPage(
          `${url}/`,
          (page) => page.status === 200 && page.body.includes("ASTRO_AWS_PAGE_MARKER"),
        ).pipe(
          // A page that never renders: say what the script logged.
          Effect.tapError(() => Effect.flatMap(scriptLog(scriptId), Effect.logError)),
        );
        expect(viaCdn(home, pullZoneId)).toBe(true);
        expect(home.body).toContain('<p id="mode">on-demand</p>');
        expect(home.body).toContain(`<p id="host">${host}</p>`);
        // A rendered page is never kept by the edge.
        expect(home.headers["cache-control"]).toContain("no-store");
        expect((yield* fetchPage(`${url}/`)).headers["cdn-cache"]).not.toBe("HIT");

        // An API route runs in the script too, once per query string.
        for (const echo of ["first", "second"]) {
          const api = yield* waitForPage(
            `${url}/api/hello?echo=${echo}`,
            (page) => page.status === 200,
          );
          expect(JSON.parse(api.body)).toEqual({ marker: "ASTRO_AWS_API_MARKER", echo });
        }

        // `public/` files and prerendered pages come from the storage zone,
        // through the middleware's cache policy.
        const robots = yield* waitForPage(`${url}/robots.txt`, (page) => page.status === 200);
        expect(viaCdn(robots, pullZoneId)).toBe(true);
        expect(robots.headers["cache-control"]).toBe(STORED);
        const prerendered = yield* waitForPage(
          `${url}/prerendered/`,
          (page) => page.status === 200 && page.body.includes("ASTRO_AWS_PRERENDERED_MARKER"),
        );
        expect(prerendered.headers["cache-control"]).toBe(STORED);
        // A path under a stored directory that storage has no file for
        // falls back to the script, which answers Astro's 404.
        const missing = yield* fetchPage(`${url}/prerendered/nope`);
        expect(missing.status).toBe(404);
        expect(missing.headers["cache-control"]).toContain("no-store");

        // Redeploy: a changed page and a changed stored page are both live,
        // and a deleted file is gone from storage and from the edge.
        const fs = yield* FileSystem.FileSystem;
        const edit = (file: string, from: string, to: string) =>
          Effect.gen(function* () {
            const source = yield* fs.readFileString(`${rootDir}/${file}`);
            yield* fs.writeFileString(`${rootDir}/${file}`, source.replace(from, to));
          });
        yield* edit("src/pages/index.astro", "<h1>", "<p>BUNNY_REDEPLOY_SSR</p><h1>");
        yield* edit("src/pages/prerendered.astro", "<h1>", "<p>BUNNY_REDEPLOY_STATIC</p><h1>");
        yield* fs.remove(`${rootDir}/public/robots.txt`);
        const updated = yield* stack.deploy(program);
        expect(updated.url).toBe(url);
        expect(updated.server!.scriptId).toBe(scriptId);
        expect(updated.assets!.uploaded).toContain("prerendered/index.html");
        expect(updated.assets!.deleted).toEqual(["robots.txt"]);
        expect(updated.assets!.purged).toBe("all");
        expect(yield* zoneFiles(storageZone)).not.toContain("robots.txt");
        yield* waitForPage(`${url}/`, (page) => page.body.includes("BUNNY_REDEPLOY_SSR"));
        yield* waitForPage(`${url}/prerendered/`, (page) =>
          page.body.includes("BUNNY_REDEPLOY_STATIC"),
        );
        // No longer a stored file: the script answers, with a 404.
        yield* waitForPage(`${url}/robots.txt`, (page) => page.status === 404);

        yield* stack.destroy();
        yield* assertSiteGone({
          pullZoneId,
          storageZoneId: storageZone.storageZoneId,
          scriptId,
        });
      }),
    { timeout: 120_000 },
  );

  // One storage zone and one pull zone: no measurable cost; ~40 s.
  test.provider(
    "static build: every page prerendered, no Edge Script",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const rootDir = yield* clone("alchemy-astro-bunny-static-");
        const site = yield* stack.deploy(
          Effect.gen(function* () {
            return yield* Bunny.Website.Astro("Docs", {
              rootDir,
              memo,
              astro: { output: "static" },
            });
          }),
        );
        const url = site.url as string;
        expect(url).toMatch(pullZoneUrl);
        expect(site.server).toBeUndefined();
        const storageZone = site.storageZone!;
        const pullZoneId = site.pullZone!.pullZoneId;
        expect((yield* core.getPullZone({ id: pullZoneId })).MiddlewareScriptId ?? 0).toBe(0);
        const root = yield* zoneFiles(storageZone);
        expect(root).toContain("index.html");
        expect(root.filter((name) => name.startsWith("serve-"))).toEqual([]);

        const home = yield* waitForPage(
          `${url}/`,
          (page) => page.status === 200 && page.body.includes("ASTRO_AWS_PAGE_MARKER"),
        );
        expect(viaCdn(home, pullZoneId)).toBe(true);
        expect(home.headers["cache-control"]).toBe("public, max-age=0");
        const prerendered = yield* waitForPage(
          `${url}/prerendered/`,
          (page) => page.status === 200,
        );
        expect(prerendered.body).toContain("ASTRO_AWS_PRERENDERED_MARKER");

        yield* stack.destroy();
        yield* assertSiteGone({ pullZoneId, storageZoneId: storageZone.storageZoneId });
      }),
    { timeout: 120_000 },
  );
});
