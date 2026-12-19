import * as Bunny from "@alchemy.run/bunny";
import { describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as pathe from "pathe";
import { cloneFixture } from "../../Cloudflare/Utils/Fixture.ts";
import { serverSiteLifecycle } from "./serverSite.ts";
import { tags, tempRoot } from "./site.ts";

const { test } = Test.make({ providers: Bunny.providers() });

/** The SvelteKit fixture shared with the AWS suite. */
const fixtureDir = pathe.resolve(import.meta.dirname, "../../AWS/Website/fixtures/sveltekit-app");
const fixtureEntries = [".gitignore", "package.json", "src", "static"];

describe("Bunny.Website.SvelteKit", { tags }, () => {
  // One storage zone, one pull zone, one Edge Script and a few dozen
  // requests: no measurable cost.
  test.provider(
    "pages render in the Edge Script, files come from storage, redeploy, destroy",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const rootDir = yield* cloneFixture(fixtureDir, {
          prefix: "alchemy-sveltekit-bunny-",
          tempRoot,
          entries: fixtureEntries,
        });
        const program = Effect.gen(function* () {
          return yield* Bunny.Website.SvelteKit("Web", {
            rootDir,
            memo: { include: ["src/**", "static/**", "package.json"] },
          });
        });

        yield* serverSiteLifecycle({
          framework: "SvelteKit",
          deploy: stack.deploy(program),
          destroy: stack.destroy(),
          rootDir,
          // A server `load` produced the marker: the page rendered in the script.
          home: ["SVELTEKIT_AWS_PAGE_MARKER"],
          api: {
            path: "/api/hello",
            body: (echo) => JSON.stringify({ marker: "SVELTEKIT_AWS_API_MARKER", echo }),
          },
          immutableDirectory: "_app/immutable/entry",
          // Kit writes `prerendered.html`; the deploy stores it at
          // `prerendered/index.html` too, which is what `/prerendered` serves.
          stored: { path: "/prerendered", marker: "SVELTEKIT_AWS_PRERENDERED_MARKER" },
          publicDirectory: "static",
          edits: [
            {
              file: "src/routes/+page.svelte",
              from: "<h1>",
              to: "<p>BUNNY_REDEPLOY_SSR</p><h1>",
              path: "/",
            },
            {
              file: "src/routes/prerendered/+page.svelte",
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
