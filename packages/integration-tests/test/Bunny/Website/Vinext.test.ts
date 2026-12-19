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

/** The example app: a dynamic page, a route handler reading the environment, an ISR page, `public/` files. */
const fixtureDir = pathe.resolve(
  import.meta.dirname,
  "../../../../../examples/bunny-website-vinext",
);
const fixtureEntries = [
  ".gitignore",
  "package.json",
  "vite.config.ts",
  "tsconfig.json",
  "app",
  "public",
];
const memo = {
  include: ["app/**", "public/**", "package.json", "vite.config.ts", "tsconfig.json"],
};

describe("Bunny.Website.Vinext", { tags }, () => {
  // One storage zone, one pull zone, one Edge Script and a few dozen
  // requests: no measurable cost; ~40 s.
  test.provider(
    "App Router renders in the Edge Script, the client build comes from storage, redeploy, destroy",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const rootDir = yield* cloneFixture(fixtureDir, {
          prefix: "alchemy-vinext-bunny-",
          tempRoot,
          entries: fixtureEntries,
        });
        const program = Effect.gen(function* () {
          return yield* Bunny.Website.Vinext("Web", {
            rootDir,
            memo,
            env: { GREETING: "Hello from vinext on an Edge Script!" },
          });
        });

        const site = yield* stack.deploy(program);
        const url = site.url as string;
        expect(url).toMatch(pullZoneUrl);
        const storageZone = site.storageZone!;
        const pullZoneId = site.pullZone!.pullZoneId;
        const scriptId = site.server!.scriptId;
        expect(site.server!.scriptType).toBe("middleware");

        // Out of band: the pull zone serves the storage zone and runs the
        // script; the zone holds the client build, no server file; the
        // script is one file within bunny.net's 10 MB.
        const zone = yield* core.getPullZone({ id: pullZoneId });
        expect(zone.StorageZoneId).toBe(storageZone.storageZoneId);
        expect(zone.MiddlewareScriptId).toBe(scriptId);
        const root = yield* zoneFiles(storageZone);
        expect(root).toContain("robots.txt");
        expect(root).toContain("_next");
        expect(root.filter((name) => /^serve-|^server$|^index\.js$/.test(name))).toEqual([]);
        const code = (yield* scripting.getEdgeScriptCode({ id: scriptId })).Code ?? "";
        expect(code).toContain("onOriginRequest");
        expect(code.length).toBeLessThan(10 * 1024 * 1024);
        yield* Effect.logInfo(`vinext server bundle: ${code.length} bytes`);

        // The page is rendered by vinext's fetch handler in the script.
        const home = yield* waitForPage(
          `${url}/`,
          (page) => page.status === 200 && page.body.includes("Hello from vinext on bunny.net!"),
        ).pipe(Effect.tapError(() => Effect.flatMap(scriptLog(scriptId), Effect.logError)));
        expect(viaCdn(home, pullZoneId)).toBe(true);
        // A static page: vinext renders it once, then answers from the
        // script's memory with `s-maxage`, and the edge keeps it.
        const kept = yield* waitForPage(`${url}/`, (page) => page.headers["cdn-cache"] === "HIT");
        expect(kept.headers["cache-control"]).toContain("s-maxage=31536000");

        // A route handler runs in the script: it reads the script's
        // variable and its own query string, once per query string.
        for (const name of ["Alchemy", "Bunny"]) {
          const api = yield* waitForPage(
            `${url}/api/hello?name=${name}`,
            (page) => page.status === 200,
          );
          expect(JSON.parse(api.body)).toEqual({
            name,
            greeting: "Hello from vinext on an Edge Script!",
          });
          expect(api.headers["cache-control"]).toContain("no-store");
        }

        const isr = yield* fetchPage(`${url}/isr`);
        expect(isr.status).toBe(200);
        expect(isr.body).toContain("revalidate 60s");

        // The stylesheet is a stored file under /_next/static: immutable.
        const css = home.body.match(/href="(\/_next\/static\/[^"]+\.css)"/);
        expect(css).not.toBeNull();
        const asset = yield* waitForPage(`${url}${css![1]!}`, (page) => page.status === 200);
        expect(viaCdn(asset, pullZoneId)).toBe(true);
        expect(asset.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
        expect(asset.body).toContain(".text-3xl");
        // A public file comes from storage and is revalidated by browsers.
        const robots = yield* waitForPage(`${url}/robots.txt`, (page) => page.status === 200);
        expect(robots.body).toContain("User-agent:");
        expect(robots.headers["cache-control"]).toBe(
          "public, max-age=0, s-maxage=31536000, must-revalidate",
        );
        // An unknown page is vinext's 404, rendered by the script.
        const missing = yield* fetchPage(`${url}/no-such-page`);
        expect(missing.status).toBe(404);
        expect(missing.headers["cache-control"]).toContain("no-store");

        // Redeploy: a changed page is live, and a deleted public file is
        // gone from storage and from the edge.
        const fs = yield* FileSystem.FileSystem;
        const page = yield* fs.readFileString(`${rootDir}/app/page.tsx`);
        yield* fs.writeFileString(
          `${rootDir}/app/page.tsx`,
          page.replace("Hello from vinext on bunny.net!", "BUNNY_REDEPLOY_VINEXT"),
        );
        yield* fs.remove(`${rootDir}/public/robots.txt`);
        const updated = yield* stack.deploy(program);
        expect(updated.url).toBe(url);
        expect(updated.server!.scriptId).toBe(scriptId);
        expect(updated.assets!.deleted).toContain("robots.txt");
        expect(yield* zoneFiles(storageZone)).not.toContain("robots.txt");
        // The new release purged the page the edge had kept.
        expect(updated.assets!.purged).toBe("all");
        yield* waitForPage(`${url}/`, (page) => page.body.includes("BUNNY_REDEPLOY_VINEXT"));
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
});
