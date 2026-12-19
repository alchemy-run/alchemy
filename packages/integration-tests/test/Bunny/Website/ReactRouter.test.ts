import * as Bunny from "@alchemy.run/bunny";
import { describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as pathe from "pathe";
import { cloneFixture } from "../../Cloudflare/Utils/Fixture.ts";
import { serverSiteLifecycle } from "./serverSite.ts";
import { tags, tempRoot } from "./site.ts";

const { test } = Test.make({ providers: Bunny.providers() });

/** The ReactRouter fixture shared with the AWS suite. */
const fixtureDir = pathe.resolve(
  import.meta.dirname,
  "../../AWS/Website/fixtures/react-router-app",
);
const fixtureEntries = [
  ".gitignore",
  "package.json",
  "react-router.config.ts",
  "vite.config.ts",
  "app",
  "public",
];

describe("Bunny.Website.ReactRouter", { tags }, () => {
  // One storage zone, one pull zone, one Edge Script and a few dozen
  // requests: no measurable cost.
  test.provider(
    "pages render in the Edge Script, files come from storage, redeploy, destroy",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const rootDir = yield* cloneFixture(fixtureDir, {
          prefix: "alchemy-react-router-bunny-",
          tempRoot,
          entries: fixtureEntries,
        });
        const program = Effect.gen(function* () {
          return yield* Bunny.Website.ReactRouter("Web", {
            rootDir,
            memo: {
              include: [
                "app/**",
                "public/**",
                "package.json",
                "react-router.config.ts",
                "vite.config.ts",
              ],
            },
            env: { REACT_ROUTER_ENV_MARKER: "bunny-env" },
          });
        });

        yield* serverSiteLifecycle({
          framework: "ReactRouter",
          deploy: stack.deploy(program),
          destroy: stack.destroy(),
          rootDir,
          // A loader produced the config and env markers: the page rendered
          // in the script, which read its variable.
          home: ["REACT_ROUTER_AWS_PAGE_MARKER", "config:", "env:bunny-env"],
          api: { path: "/api/hello", body: (echo) => `REACT_ROUTER_AWS_API_MARKER:${echo}` },
          immutableDirectory: "assets",
          edits: [
            {
              file: "app/routes/home.tsx",
              from: "<h1>REACT_ROUTER_AWS_PAGE_MARKER</h1>",
              to: "<h1>REACT_ROUTER_AWS_PAGE_MARKER</h1><p>BUNNY_REDEPLOY_SSR</p>",
              path: "/",
            },
          ],
        });
      }),
    { timeout: 120_000 },
  );
});
