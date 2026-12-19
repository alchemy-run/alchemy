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

const clone = (prefix: string) =>
  cloneFixture(fixtureDir, { prefix, tempRoot, entries: fixtureEntries });

describe("Bunny.Website.Vinext local", { tags }, () => {
  test.provider(
    "alchemy dev runs vinext dev with no bunny.net resources",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const rootDir = yield* clone("alchemy-vinext-bunny-local-");
        const site = yield* stack.deploy(
          Effect.gen(function* () {
            return yield* Bunny.Website.Vinext("Web", {
              rootDir,
              env: { GREETING: "vinext-bunny-dev-env" },
            });
          }),
        );
        expect(site.url as string).toMatch(localUrl);
        expect(site.storageZone).toBeUndefined();
        expect(site.pullZone).toBeUndefined();
        expect(site.assets).toBeUndefined();
        expect(site.server).toBeUndefined();
        const url = (site.url as string).replace(/\/$/, "");

        // The dev server renders the page; `env` reaches its process.
        yield* waitForPage(
          `${url}/`,
          (page) => page.status === 200 && page.body.includes("Hello from vinext on bunny.net!"),
          { spacing: "2 seconds", times: 40 },
        );
        const api = yield* waitForPage(`${url}/api/hello?name=dev`, (page) => page.status === 200);
        expect(JSON.parse(api.body)).toEqual({ name: "dev", greeting: "vinext-bunny-dev-env" });

        // An edit shows up on the next request without a redeploy.
        const fs = yield* FileSystem.FileSystem;
        const routePath = `${rootDir}/app/api/hello/route.ts`;
        const source = yield* fs.readFileString(routePath);
        yield* fs.writeFileString(routePath, source.replace("{ name,", '{ name: "edited",'));
        const edited = yield* waitForPage(`${url}/api/hello?name=dev`, (page) =>
          page.body.includes("edited"),
        );
        expect(JSON.parse(edited.body)).toEqual({
          name: "edited",
          greeting: "vinext-bunny-dev-env",
        });

        yield* stack.destroy();
        const gone = yield* fetchPage(`${url}/`).pipe(
          Effect.as("serving" as const),
          Effect.catch(() => Effect.succeed("stopped" as const)),
        );
        expect(gone).toBe("stopped");
      }),
    { timeout: 120_000 },
  );

  // One storage zone, one pull zone and one Edge Script: no measurable cost.
  test.provider(
    "Alchemy.remote() deploys the site to bunny.net during dev",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const rootDir = yield* clone("alchemy-vinext-bunny-remote-");
        const site = yield* stack.deploy(
          Effect.gen(function* () {
            return yield* Bunny.Website.Vinext("Web", { rootDir, memo });
          }).pipe(Alchemy.remote()),
        );
        const url = site.url as string;
        expect(url).toMatch(pullZoneUrl);
        const storageZone = site.storageZone!;
        const pullZoneId = site.pullZone!.pullZoneId;
        const scriptId = site.server!.scriptId;

        // Out of band: the client build is in the real storage zone, and
        // the real script renders the page.
        expect(yield* zoneFiles(storageZone)).toContain("_next");
        const home = yield* waitForPage(
          `${url}/`,
          (page) => page.status === 200 && page.body.includes("Hello from vinext on bunny.net!"),
        );
        expect(viaCdn(home, pullZoneId)).toBe(true);

        // Destroy deletes the live zones and script (rows stamped `live`).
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
