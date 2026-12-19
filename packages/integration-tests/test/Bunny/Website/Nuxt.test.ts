import * as Bunny from "@alchemy.run/bunny";
import { describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as pathe from "pathe";
import { cloneFixture } from "../../Cloudflare/Utils/Fixture.ts";
import { serverSiteLifecycle } from "./serverSite.ts";
import { tags, tempRoot } from "./site.ts";

const { test } = Test.make({ providers: Bunny.providers() });

/** The Nuxt fixture shared with the AWS suite. */
const fixtureDir = pathe.resolve(import.meta.dirname, "../../AWS/Website/fixtures/nuxt-app");
const fixtureEntries = [".gitignore", "package.json", "nuxt.config.ts", "app", "server", "public"];

describe("Bunny.Website.Nuxt", { tags }, () => {
  // One storage zone, one pull zone, one Edge Script and a few dozen
  // requests: no measurable cost.
  test.provider(
    "pages render in the Edge Script, files come from storage, redeploy, destroy",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const rootDir = yield* cloneFixture(fixtureDir, {
          prefix: "alchemy-nuxt-app-bunny-",
          tempRoot,
          entries: fixtureEntries,
        });
        const program = Effect.gen(function* () {
          return yield* Bunny.Website.Nuxt("Web", {
            rootDir,
            env: { NUXT_PUBLIC_ENV_MARKER: "bunny-env" },
          });
        });

        yield* serverSiteLifecycle({
          framework: "Nuxt",
          deploy: stack.deploy(program),
          destroy: stack.destroy(),
          rootDir,
          home: ["NUXT_AWS_PAGE_MARKER", "config:nuxt-aws-user-config-loaded", "env:bunny-env"],
          api: {
            path: "/api/hello",
            body: (echo) => JSON.stringify({ marker: "NUXT_AWS_API_MARKER", method: "GET", echo }),
          },
          immutableDirectory: "_nuxt",
          stored: { path: "/prerendered", marker: "NUXT_AWS_PRERENDERED_MARKER" },
          edits: [
            {
              file: "app/pages/index.vue",
              from: "<h1>",
              to: "<p>BUNNY_REDEPLOY_SSR</p><h1>",
              path: "/",
            },
            {
              file: "app/pages/prerendered.vue",
              from: "<h1>",
              to: "<p>BUNNY_REDEPLOY_STATIC</p><h1>",
              path: "/prerendered",
            },
          ],
        });
      }),
    { timeout: 120_000 },
  );
});
