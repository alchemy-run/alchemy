import * as Bunny from "@alchemy.run/bunny";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as pathe from "pathe";
import { cloneFixture } from "../../Cloudflare/Utils/Fixture.ts";
import { tempRoot, waitForPage } from "./site.ts";

const { test } = Test.make({ providers: Bunny.providers(), dev: true });

const fixtureDir = pathe.resolve(import.meta.dirname, "../../Cloudflare/Website/vite-spa-fixture");

describe(
  "Bunny.Website.Vite local",
  { tags: ["provider:bunny", "provider:bunny:website", "local"] },
  () => {
    test.provider(
      "alchemy dev runs Vite's own dev server with no bunny.net resources",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const rootDir = yield* cloneFixture(fixtureDir, {
            prefix: "alchemy-vite-bunny-local-",
            tempRoot,
            entries: ["index.html", "package.json", "src"],
          });
          const site = yield* stack.deploy(
            Effect.gen(function* () {
              return yield* Bunny.Website.Vite("Web", { rootDir });
            }),
          );
          expect(site.url as string).toMatch(/^http:\/\/(localhost|127\.0\.0\.1):\d+\/?$/);
          expect(site.storageZone).toBeUndefined();
          expect(site.pullZone).toBeUndefined();
          expect(site.assets).toBeUndefined();
          const url = (site.url as string).replace(/\/$/, "");

          // Vite serves the shell with its HMR client, not a build.
          const home = yield* waitForPage(
            `${url}/`,
            (page) => page.status === 200 && page.body.includes("Vite SPA fixture"),
            { spacing: "2 seconds", times: 40 },
          );
          expect(home.body).toContain("/@vite/client");

          yield* stack.destroy();
        }),
      { timeout: 120_000 },
    );
  },
);
