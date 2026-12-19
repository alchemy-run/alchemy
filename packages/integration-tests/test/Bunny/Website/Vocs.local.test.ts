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

const fixtureDir = pathe.resolve(import.meta.dirname, "../../Azure/Website/fixtures/vocs-app");
const fixtureEntries = [
  ".gitignore",
  "package.json",
  "tsconfig.json",
  "vocs.config.ts",
  "src",
  "public",
];

describe("Bunny.Website.Vocs local", { tags: localTags }, () => {
  test.provider(
    "alchemy dev runs Vocs' own dev server with no bunny.net resources",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const rootDir = yield* cloneFixture(fixtureDir, {
          prefix: "alchemy-vocs-bunny-local-",
          tempRoot,
          entries: fixtureEntries,
        });
        yield* devSiteLifecycle({
          deploy: stack.deploy(
            Effect.gen(function* () {
              return yield* Bunny.Website.Vocs("Docs", { rootDir });
            }),
          ),
          destroy: stack.destroy(),
          pages: [
            { path: "/", marker: "VOCS_AZURE_PAGE_MARKER" },
            { path: "/guide", marker: "VOCS_AZURE_GUIDE_MARKER" },
            { path: "/hello.txt", marker: "vocs-azure-public-marker" },
          ],
        });
      }),
    { timeout: 180_000 },
  );
});
