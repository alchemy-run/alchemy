import * as Bunny from "@alchemy.run/bunny";
import { describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as pathe from "pathe";
import { cloneFixture } from "../../Cloudflare/Utils/Fixture.ts";
import { serverSiteLifecycle } from "./serverSite.ts";
import { tags, tempRoot } from "./site.ts";

const { test } = Test.make({ providers: Bunny.providers() });

/** The Waku fixture shared with the AWS suite. */
const fixtureDir = pathe.resolve(import.meta.dirname, "../../AWS/Website/fixtures/waku-app");
const fixtureEntries = [".gitignore", "package.json", "tsconfig.json", "src", "public"];

describe("Bunny.Website.Waku", { tags }, () => {
  // One storage zone, one pull zone, one Edge Script and a few dozen
  // requests: no measurable cost.
  test.provider(
    "pages render in the Edge Script, files come from storage, redeploy, destroy",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const rootDir = yield* cloneFixture(fixtureDir, {
          prefix: "alchemy-waku-app-bunny-",
          tempRoot,
          entries: fixtureEntries,
        });
        const program = Effect.gen(function* () {
          return yield* Bunny.Website.Waku("Web", {
            rootDir,
          });
        });

        yield* serverSiteLifecycle({
          framework: "Waku",
          deploy: stack.deploy(program),
          destroy: stack.destroy(),
          rootDir,
          home: ["WAKU_AWS_PAGE_MARKER", "WAKU_AWS_LAYOUT_MARKER"],
          api: {
            path: "/echo",
            body: (echo) => JSON.stringify({ marker: "WAKU_AWS_API_MARKER", echo }),
          },
          immutableDirectory: "assets",
          stored: { path: "/about", marker: "WAKU_AWS_STATIC_MARKER" },
          edits: [
            {
              file: "src/pages/index.tsx",
              from: "WAKU_AWS_PAGE_MARKER",
              to: "WAKU_AWS_PAGE_MARKER BUNNY_REDEPLOY_SSR",
              path: "/",
            },
            {
              file: "src/pages/about.tsx",
              from: "WAKU_AWS_STATIC_MARKER",
              to: "WAKU_AWS_STATIC_MARKER BUNNY_REDEPLOY_STATIC",
              path: "/about",
            },
          ],
        });
      }),
    { timeout: 120_000 },
  );
});
