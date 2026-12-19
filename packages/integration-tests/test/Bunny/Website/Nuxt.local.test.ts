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

const fixtureDir = pathe.resolve(import.meta.dirname, "../../AWS/Website/fixtures/nuxt-app");
const fixtureEntries = [".gitignore", "package.json", "nuxt.config.ts", "app", "server", "public"];

const clone = (prefix: string) =>
  cloneFixture(fixtureDir, { prefix, tempRoot, entries: fixtureEntries });

describe("Bunny.Website.Nuxt local", { tags: localTags }, () => {
  test.provider(
    "alchemy dev runs the framework's own dev server with no bunny.net resources",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const rootDir = yield* clone("alchemy-nuxt-app-bunny-local-");
        yield* devServerLifecycle({
          deploy: stack.deploy(
            Effect.gen(function* () {
              return yield* Bunny.Website.Nuxt("Web", { rootDir });
            }),
          ),
          destroy: stack.destroy(),
          rootDir,
          home: "NUXT_AWS_PAGE_MARKER",
          edit: {
            file: "server/api/hello.ts",
            from: "NUXT_AWS_API_MARKER",
            to: "NUXT_AWS_API_MARKER_V2",
            path: "/api/hello?echo=dev",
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

        const rootDir = yield* clone("alchemy-nuxt-app-bunny-remote-");
        yield* remoteLifecycle({
          deploy: stack.deploy(
            Effect.gen(function* () {
              return yield* Bunny.Website.Nuxt("Web", { rootDir });
            }).pipe(Alchemy.remote()),
          ),
          destroy: stack.destroy(),
          home: "NUXT_AWS_PAGE_MARKER",
        });
      }),
    { timeout: 120_000 },
  );
});
