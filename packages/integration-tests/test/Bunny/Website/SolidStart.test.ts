import * as Bunny from "@alchemy.run/bunny";
import { describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as pathe from "pathe";
import { cloneFixture } from "../../Cloudflare/Utils/Fixture.ts";
import { serverSiteLifecycle } from "./serverSite.ts";
import { tags, tempRoot } from "./site.ts";

const { test } = Test.make({ providers: Bunny.providers() });

/** The SolidStart fixture shared with the AWS suite. */
const fixtureDir = pathe.resolve(import.meta.dirname, "../../AWS/Website/fixtures/solidstart-app");
const fixtureEntries = [".gitignore", "package.json", "vite.config.ts", "src", "public"];

describe("Bunny.Website.SolidStart", { tags }, () => {
  // One storage zone, one pull zone, one Edge Script and a few dozen
  // requests: no measurable cost.
  test.provider(
    "pages render in the Edge Script, files come from storage, redeploy, destroy",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const rootDir = yield* cloneFixture(fixtureDir, {
          prefix: "alchemy-solidstart-app-bunny-",
          tempRoot,
          entries: fixtureEntries,
        });
        const program = Effect.gen(function* () {
          return yield* Bunny.Website.SolidStart("Web", {
            rootDir,
            env: { SOLIDSTART_ENV_MARKER: "bunny-env" },
            nitro: { prerender: { routes: ["/prerendered"] } },
          });
        });

        yield* serverSiteLifecycle({
          framework: "SolidStart",
          deploy: stack.deploy(program),
          destroy: stack.destroy(),
          rootDir,
          home: [
            "SOLIDSTART_AWS_PAGE_MARKER",
            "config:solidstart-aws-user-config-loaded",
            "env:bunny-env",
          ],
          api: { path: "/api/hello", body: (echo) => `SOLIDSTART_AWS_API_MARKER:${echo}` },
          immutableDirectory: "_build/assets",
          stored: { path: "/prerendered", marker: "SOLIDSTART_AWS_PRERENDERED_MARKER" },
          // The fixture has no catch-all route: SolidStart renders its shell.
          unknownPathStatus: 200,
          edits: [
            {
              file: "src/routes/index.tsx",
              from: "SOLIDSTART_AWS_PAGE_MARKER</h1>",
              to: "SOLIDSTART_AWS_PAGE_MARKER BUNNY_REDEPLOY_SSR</h1>",
              path: "/",
            },
          ],
        });
      }),
    { timeout: 120_000 },
  );
});
