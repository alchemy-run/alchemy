import * as Bunny from "@alchemy.run/bunny";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as pathe from "pathe";
import { cloneFixture } from "../../Cloudflare/Utils/Fixture.ts";
import {
  assertSiteGone,
  fetchPage,
  pullZoneUrl,
  tempRoot,
  viaCdn,
  waitForPage,
  zoneFiles,
} from "./site.ts";

// `dev: true` runs the local providers behind the RPC sidecar, like `alchemy dev`.
const { test } = Test.make({ providers: Bunny.providers(), dev: true });

const tags = ["provider:bunny", "provider:bunny:website", "local"];

/** A dev server's own address: `http://localhost:<port>` or `http://127.0.0.1:<port>`. */
const localUrl = /^http:\/\/(localhost|127\.0\.0\.1):\d+\/?$/;

const fixtureDir = pathe.resolve(import.meta.dirname, "../../AWS/Website/fixtures/astro-app");
const fixtureEntries = [".gitignore", "package.json", "astro.config.mjs", "src", "public"];
const memo = { include: ["src/**", "public/**", "package.json", "astro.config.mjs"] };

const clone = (prefix: string) =>
  cloneFixture(fixtureDir, { prefix, tempRoot, entries: fixtureEntries });

describe("Bunny.Website.Astro local", { tags }, () => {
  test.provider(
    "alchemy dev runs Astro's own dev server with no bunny.net resources",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const rootDir = yield* clone("alchemy-astro-bunny-local-");
        const site = yield* stack.deploy(
          Effect.gen(function* () {
            return yield* Bunny.Website.Astro("Web", { rootDir });
          }),
        );
        expect(site.url as string).toMatch(localUrl);
        expect(site.storageZone).toBeUndefined();
        expect(site.pullZone).toBeUndefined();
        expect(site.assets).toBeUndefined();
        expect(site.server).toBeUndefined();
        const url = (site.url as string).replace(/\/$/, "");

        // The dev server renders on demand and runs API routes.
        const home = yield* waitForPage(
          `${url}/`,
          (page) => page.status === 200 && page.body.includes("ASTRO_AWS_PAGE_MARKER"),
          { spacing: "2 seconds", times: 40 },
        );
        expect(home.body).toMatch(/id="mode"[^>]*>on-demand</);

        // An edit shows up on the next request without a redeploy.
        const fs = yield* FileSystem.FileSystem;
        const helloPath = `${rootDir}/src/pages/api/hello.ts`;
        const source = yield* fs.readFileString(helloPath);
        yield* fs.writeFileString(
          helloPath,
          source.replace('"ASTRO_AWS_API_MARKER"', '"ASTRO_BUNNY_DEV_EDIT"'),
        );
        const edited = yield* waitForPage(`${url}/api/hello?echo=dev`, (page) =>
          page.body.includes("ASTRO_BUNNY_DEV_EDIT"),
        );
        expect(JSON.parse(edited.body)).toEqual({ marker: "ASTRO_BUNNY_DEV_EDIT", echo: "dev" });

        yield* stack.destroy();
        const gone = yield* fetchPage(`${url}/`).pipe(
          Effect.as("serving" as const),
          Effect.catch(() => Effect.succeed("stopped" as const)),
        );
        expect(gone).toBe("stopped");
      }),
    { timeout: 120_000 },
  );

  // One storage zone and one pull zone: no measurable cost.
  test.provider(
    "Alchemy.remote() deploys the site to bunny.net during dev",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const rootDir = yield* clone("alchemy-astro-bunny-remote-");
        const site = yield* stack.deploy(
          Effect.gen(function* () {
            return yield* Bunny.Website.Astro("Web", {
              rootDir,
              astro: { output: "static" },
              memo,
            });
          }).pipe(Alchemy.remote()),
        );
        const url = site.url as string;
        expect(url).toMatch(pullZoneUrl);
        expect(site.server).toBeUndefined();
        const storageZone = site.storageZone!;
        const pullZoneId = site.pullZone!.pullZoneId;

        // Out of band: the prerendered pages are in the real storage zone.
        expect(yield* zoneFiles(storageZone)).toContain("index.html");
        const home = yield* waitForPage(
          `${url}/`,
          (page) => page.status === 200 && page.body.includes("ASTRO_AWS_PAGE_MARKER"),
        );
        expect(viaCdn(home, pullZoneId)).toBe(true);

        // Destroy deletes the live zones (rows stamped `live`).
        yield* stack.destroy();
        yield* assertSiteGone({ pullZoneId, storageZoneId: storageZone.storageZoneId });
      }),
    { timeout: 120_000 },
  );
});
