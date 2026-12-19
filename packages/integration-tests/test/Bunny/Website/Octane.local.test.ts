import * as Bunny from "@alchemy.run/bunny";
import { describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as pathe from "pathe";
import { cloneFixture } from "../../Cloudflare/Utils/Fixture.ts";
import { devServerLifecycle, remoteLifecycle } from "./devRemoteSite.ts";
import { localTags } from "./localSite.ts";
import { tempRoot } from "./site.ts";

// `dev: true` runs the local providers behind the RPC sidecar, like `alchemy dev`.
const { test } = Test.make({ providers: Bunny.providers(), dev: true });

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

const clone = (prefix: string) =>
  cloneFixture(fixtureDir, { prefix, tempRoot, entries: fixtureEntries });

describe("Bunny.Website.Octane local", { tags: localTags }, () => {
  test.provider(
    "alchemy dev runs the framework's own dev server with no bunny.net resources",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const rootDir = yield* clone("alchemy-octane-app-bunny-local-");
        yield* devServerLifecycle({
          deploy: stack.deploy(
            Effect.gen(function* () {
              return yield* Bunny.Website.Octane("Web", { rootDir });
            }),
          ),
          destroy: stack.destroy(),
          rootDir,
          home: "OCTANE_AWS_PAGE_MARKER",
          edit: {
            file: "src/App.tsx",
            from: "OCTANE_AWS_PAGE_MARKER",
            to: "OCTANE_AWS_PAGE_MARKER_V2",
            path: "/",
          },
        });
      }),
    { timeout: 120_000 },
  );

  // One storage zone, one pull zone and one Edge Script: no measurable cost.
  test.provider(
    "Alchemy.remote() deploys the site to bunny.net during dev",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const rootDir = yield* clone("alchemy-octane-app-bunny-remote-");
        yield* remoteLifecycle({
          deploy: stack.deploy(
            Effect.gen(function* () {
              return yield* Bunny.Website.Octane("Web", { rootDir });
            }).pipe(Alchemy.remote()),
          ),
          destroy: stack.destroy(),
          home: "OCTANE_AWS_PAGE_MARKER",
        });
      }),
    { timeout: 120_000 },
  );
});
