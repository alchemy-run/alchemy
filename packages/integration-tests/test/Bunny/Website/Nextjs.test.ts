import * as Bunny from "@alchemy.run/bunny";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as containers from "@distilled.cloud/bunny/containers";
import * as core from "@distilled.cloud/bunny/core";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schedule from "effect/Schedule";
import * as pathe from "pathe";
import { Images, repository } from "../Containers/fixtures/images.ts";
import {
  assertSiteGone,
  fetchPage,
  pullZoneUrl,
  tags,
  viaCdn,
  waitForPage,
  zoneFiles,
} from "./site.ts";

const { test } = Test.make({ providers: Bunny.providers() });

// Built in place: `next` and the image's pinned packages resolve from the
// example's own node_modules and the workspace lockfile. One build at a
// time in that directory: the label is shared with Nextjs.local.test.ts.
const rootDir = pathe.resolve(import.meta.dirname, "../../../../../examples/bunny-website-nextjs");
const exclusive = "bunny:website-nextjs-example";

const memo = {
  include: [
    "app/**",
    "public/**",
    "package.json",
    "next.config.mjs",
    "postcss.config.mjs",
    "tsconfig.json",
  ],
};

const GREETING = "Hello from Next.js in a container!";

const program = Effect.gen(function* () {
  const repo = yield* repository("website-nextjs");
  return yield* Bunny.Website.Nextjs("Web", {
    rootDir,
    memo,
    // ttl.sh keeps an image for a day and takes any credentials.
    push: { repository: repo },
    registry: Images,
    env: { GREETING },
  });
});

/** bunny.net's numeric code of the `originMagicContainers` edge rule action. */
const ORIGIN_MAGIC_CONTAINERS = 22;

const applicationGone = (appId: string) =>
  containers.getApplication({ appId }).pipe(
    Effect.as("found" as const),
    Effect.catchTag(["ApplicationNotFound", "NotFound"], () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

describe("Bunny.Website.Nextjs", { tags }, () => {
  // One storage zone, one pull zone, one Edge Script and one container
  // instance for about a minute: well under $0.01; ~50 s.
  test.provider(
    "pages render in a container behind the pull zone, static files come from storage, destroy",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const site = yield* stack.deploy(program);
        const url = site.url as string;
        expect(url).toMatch(pullZoneUrl);
        const host = new URL(url).host;
        const storageZone = site.storageZone!;
        const pullZoneId = site.pullZone!.pullZoneId;
        const scriptId = site.server!.scriptId;
        const applicationId = site.application!.applicationId;
        expect(site.server!.scriptType).toBe("middleware");

        // Out of band: the pull zone's origin is the storage zone, and one
        // edge rule makes the container the origin of every other path.
        const zone = yield* core.getPullZone({ id: pullZoneId });
        expect(zone.StorageZoneId).toBe(storageZone.storageZoneId);
        expect(zone.MiddlewareScriptId).toBe(scriptId);
        const rules = (zone.EdgeRules ?? []).filter(
          (rule) => rule.ActionType === ORIGIN_MAGIC_CONTAINERS,
        );
        expect(rules.map((rule) => rule.ActionParameter1)).toEqual([applicationId]);
        const stored = (rules[0]!.Triggers ?? []).flatMap(
          (trigger) => trigger.PatternMatches ?? [],
        );
        expect(stored).toContain(`https://${host}/_next/static/*`);
        expect(stored).toContain(`https://${host}/robots.txt`);
        // The container runs the image pushed for it.
        const app = yield* containers.getApplication({ appId: applicationId });
        expect(app.status).toBe("active");
        expect(
          app.containerTemplates.map(
            (template) => `${template.imageNamespace}/${template.imageName}`,
          ),
        ).toEqual([(yield* repository("website-nextjs")).replace(/^ttl\.sh\//, "")]);
        // The storage zone holds the static files and nothing of the server.
        const root = yield* zoneFiles(storageZone);
        expect(root).toEqual(["_next", "robots.txt"]);
        expect(yield* zoneFiles(storageZone, "_next")).toEqual(["static"]);

        // `/` is rendered by Next at request time: it reads the container's
        // environment, and the edge keeps nothing of it.
        const home = yield* waitForPage(
          `${url}/`,
          (page) => page.status === 200 && page.body.includes(GREETING),
          { spacing: "3 seconds", times: 20 },
        );
        expect(viaCdn(home, pullZoneId)).toBe(true);
        expect(home.headers["cache-control"]).toContain("no-store");
        expect((yield* fetchPage(`${url}/`)).headers["cdn-cache"]).not.toBe("HIT");

        // A route handler runs in the container and sees the site's host.
        const api = yield* waitForPage(`${url}/api/host`, (page) => page.status === 200);
        expect(JSON.parse(api.body)).toEqual({ host });
        // It sets no Cache-Control: the middleware marks it uncacheable.
        expect(api.headers["cache-control"]).toContain("no-store");

        // A prerendered page comes from the container with Next's
        // `s-maxage`, and the edge keeps it.
        const about = yield* waitForPage(
          `${url}/about`,
          (page) => page.status === 200 && page.headers["cdn-cache"] === "HIT",
        );
        expect(about.body).toContain("About this site");
        expect(about.headers["cache-control"]).toContain("s-maxage=31536000");

        // The stylesheet is a stored file under /_next/static: immutable.
        const css = home.body.match(/\/_next\/static\/[^"']+\.css/);
        expect(css).not.toBeNull();
        const asset = yield* waitForPage(`${url}${css![0]}`, (page) => page.status === 200);
        expect(viaCdn(asset, pullZoneId)).toBe(true);
        expect(asset.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
        expect(asset.body).toContain(".text-3xl");
        // A public file comes from storage and is revalidated by browsers.
        const robots = yield* waitForPage(`${url}/robots.txt`, (page) => page.status === 200);
        expect(robots.body).toContain("User-agent: *");
        expect(robots.headers["cache-control"]).toBe(
          "public, max-age=0, s-maxage=31536000, must-revalidate",
        );
        // A path that is no stored file is Next's: its image optimizer, its 404.
        expect((yield* fetchPage(`${url}/_next/image`)).status).toBe(400);
        expect((yield* fetchPage(`${url}/no-such-page`)).status).toBe(404);

        yield* stack.destroy();
        yield* assertSiteGone({
          pullZoneId,
          storageZoneId: storageZone.storageZoneId,
          scriptId,
        });
        expect(yield* applicationGone(applicationId)).toBe("gone");
      }),
    { timeout: 120_000, exclusive },
  );

  // A change to the app is a rolling update of the container: 47-95 s on
  // top of the first deploy, past the 120 s budget. Run with
  // BUNNY_TEST_SLOW=1 (~3 min, well under $0.01).
  test.provider.skipIf(!process.env.BUNNY_TEST_SLOW)(
    "a redeploy rolls the container, purges the pages the edge kept and removes a deleted file",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const fs = yield* FileSystem.FileSystem;
        const pagePath = `${rootDir}/app/about/page.jsx`;
        const robotsPath = `${rootDir}/public/robots.txt`;
        const page = yield* fs.readFileString(pagePath);
        const robots = yield* fs.readFileString(robotsPath);

        yield* Effect.gen(function* () {
          const site = yield* stack.deploy(program);
          const url = site.url as string;
          const storageZone = site.storageZone!;
          const applicationId = site.application!.applicationId;
          // The edge holds the prerendered page.
          yield* waitForPage(
            `${url}/about`,
            (response) => response.status === 200 && response.headers["cdn-cache"] === "HIT",
            { spacing: "3 seconds", times: 20 },
          );
          yield* waitForPage(`${url}/robots.txt`, (response) => response.status === 200);

          yield* fs.writeFileString(
            pagePath,
            page.replace("About this site", "BUNNY_REDEPLOY_NEXTJS"),
          );
          yield* fs.remove(robotsPath);
          const updated = yield* stack.deploy(program);
          expect(updated.url).toBe(url);
          expect(updated.application!.applicationId).toBe(applicationId);
          expect(updated.application!.codeHash).not.toBe(site.application!.codeHash);
          expect(updated.assets!.deleted).toContain("robots.txt");
          expect(updated.assets!.purged).toBe("all");
          expect(yield* zoneFiles(storageZone)).toEqual(["_next"]);

          // The new image answers, and the page the edge had kept is gone.
          yield* waitForPage(`${url}/about`, (response) =>
            response.body.includes("BUNNY_REDEPLOY_NEXTJS"),
          );
          // No longer a stored path: the container answers, with Next's 404.
          yield* waitForPage(`${url}/robots.txt`, (response) => response.status === 404);

          yield* stack.destroy();
          yield* assertSiteGone({
            pullZoneId: site.pullZone!.pullZoneId,
            storageZoneId: storageZone.storageZoneId,
            scriptId: site.server!.scriptId,
          });
          expect(yield* applicationGone(applicationId)).toBe("gone");
        }).pipe(
          // Always leave the example as it is checked in.
          Effect.ensuring(
            Effect.ignore(
              Effect.all([
                fs.writeFileString(pagePath, page),
                fs.writeFileString(robotsPath, robots),
              ]),
            ),
          ),
        );
      }),
    { timeout: 420_000, exclusive },
  );
});
