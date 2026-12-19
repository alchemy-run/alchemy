import * as Bunny from "@alchemy.run/bunny";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as pathe from "pathe";
import { cloneFixture } from "../../Cloudflare/Utils/Fixture.ts";
import { fetchPage, tempRoot, waitForPage } from "./site.ts";

const { test } = Test.make({ providers: Bunny.providers(), dev: true });

const fixtureDir = pathe.resolve(import.meta.dirname, "../../Azure/Website/fixtures/static-site");

describe(
  "Bunny.Website.StaticSite local",
  { tags: ["provider:bunny", "provider:bunny:website", "local"] },
  () => {
    test.provider(
      "dev builds and serves outdir locally with no bunny.net resources",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const cwd = yield* cloneFixture(fixtureDir, {
            prefix: "alchemy-static-site-bunny-local-",
            tempRoot,
            entries: ["build.mjs", "src"],
          });
          const site = yield* stack.deploy(
            Effect.gen(function* () {
              return yield* Bunny.Website.StaticSite("Site", {
                cwd,
                command: "node build.mjs",
                outdir: "public",
                errorPage: "404.html",
              });
            }),
          );
          expect(site.url as string).toMatch(/^http:\/\/(localhost|127\.0\.0\.1):\d+\/?$/);
          expect(site.storageZone).toBeUndefined();
          expect(site.pullZone).toBeUndefined();
          expect(site.assets).toBeUndefined();
          const url = (site.url as string).replace(/\/$/, "");

          const home = yield* waitForPage(
            `${url}/`,
            (page) => page.status === 200 && page.body.includes("Azure static site fixture"),
          );
          expect(home.headers["content-type"]).toContain("text/html");
          const missing = yield* fetchPage(`${url}/no-such-page`);
          expect(missing.status).toBe(404);
          expect(missing.body).toContain("page not found");

          yield* stack.destroy();
        }),
      { timeout: 120_000 },
    );
  },
);
