import * as Bunny from "@alchemy.run/bunny";
import { describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as pathe from "pathe";
import { cloneFixture } from "../../Cloudflare/Utils/Fixture.ts";
import { serverSiteLifecycle } from "./serverSite.ts";
import { tags, tempRoot } from "./site.ts";

const { test } = Test.make({ providers: Bunny.providers() });

/** The Octane fixture shared with the AWS suite. */
const fixtureDir = pathe.resolve(import.meta.dirname, "../../AWS/Website/fixtures/octane-app");
const fixtureEntries = [
  ".gitignore",
  "package.json",
  "octane.config.ts",
  "vite.config.ts",
  "index.html",
  "src",
  "public",
];

describe("Bunny.Website.Octane", { tags }, () => {
  // One storage zone, one pull zone, one Edge Script and a few dozen
  // requests: no measurable cost.
  test.provider(
    "pages render in the Edge Script, files come from storage, redeploy, destroy",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const rootDir = yield* cloneFixture(fixtureDir, {
          prefix: "alchemy-octane-app-bunny-",
          tempRoot,
          entries: fixtureEntries,
        });
        const program = Effect.gen(function* () {
          return yield* Bunny.Website.Octane("Web", {
            rootDir,
          });
        });

        yield* serverSiteLifecycle({
          framework: "Octane",
          deploy: stack.deploy(program),
          destroy: stack.destroy(),
          rootDir,
          home: ["OCTANE_AWS_PAGE_MARKER"],
          api: {
            path: "/api/hello",
            body: (echo) => JSON.stringify({ marker: "OCTANE_AWS_API_MARKER", echo }),
          },
          immutableDirectory: "assets",
          edits: [
            {
              file: "src/App.tsx",
              from: "OCTANE_AWS_PAGE_MARKER",
              to: "OCTANE_AWS_PAGE_MARKER BUNNY_REDEPLOY_SSR",
              path: "/",
            },
          ],
        });
      }),
    { timeout: 120_000 },
  );
});
