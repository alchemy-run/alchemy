import * as Bunny from "@alchemy.run/bunny";
import { describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as pathe from "pathe";
import { cloneFixture } from "../../Cloudflare/Utils/Fixture.ts";
import { devSiteLifecycle, localTags } from "./localSite.ts";
import { tempRoot } from "./site.ts";

// `dev: true` runs the local providers behind the RPC sidecar, like `alchemy dev`.
const { test } = Test.make({ providers: Bunny.providers(), dev: true });

const fixtureDir = pathe.resolve(import.meta.dirname, "../../AWS/Website/fixtures/sveltekit-app");
const fixtureEntries = [".gitignore", "package.json", "src", "static"];

describe("Bunny.Website.SvelteKit local", { tags: localTags }, () => {
  test.provider(
    "alchemy dev runs kit's own dev server with no bunny.net resources",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const rootDir = yield* cloneFixture(fixtureDir, {
          prefix: "alchemy-sveltekit-bunny-local-",
          tempRoot,
          entries: fixtureEntries,
        });
        yield* devSiteLifecycle({
          deploy: stack.deploy(
            Effect.gen(function* () {
              return yield* Bunny.Website.SvelteKit("Web", { rootDir });
            }),
          ),
          destroy: stack.destroy(),
          pages: [
            { path: "/", marker: "SVELTEKIT_AWS_PAGE_MARKER" },
            { path: "/api/hello?echo=dev-roundtrip", marker: '"echo":"dev-roundtrip"' },
            { path: "/prerendered", marker: "SVELTEKIT_AWS_PRERENDERED_MARKER" },
          ],
        });
      }),
    { timeout: 120_000 },
  );
});
