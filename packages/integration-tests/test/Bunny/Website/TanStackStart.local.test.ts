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

const fixtureDir = pathe.resolve(
  import.meta.dirname,
  "../../AWS/Website/fixtures/tanstack-start-app",
);
const fixtureEntries = [".gitignore", "package.json", "vite.config.ts", "src", "public"];

const clone = (prefix: string) =>
  cloneFixture(fixtureDir, { prefix, tempRoot, entries: fixtureEntries });

describe("Bunny.Website.TanStackStart local", { tags: localTags }, () => {
  test.provider(
    "alchemy dev runs the framework's own dev server with no bunny.net resources",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const rootDir = yield* clone("alchemy-tanstack-start-app-bunny-local-");
        yield* devServerLifecycle({
          deploy: stack.deploy(
            Effect.gen(function* () {
              return yield* Bunny.Website.TanStackStart("Web", { rootDir });
            }),
          ),
          destroy: stack.destroy(),
          rootDir,
          home: "TANSTACK_AWS_PAGE_MARKER",
          edit: {
            file: "src/routes/api.hello.ts",
            from: "TANSTACK_AWS_API_MARKER",
            to: "TANSTACK_AWS_API_MARKER_V2",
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

        const rootDir = yield* clone("alchemy-tanstack-start-app-bunny-remote-");
        yield* remoteLifecycle({
          deploy: stack.deploy(
            Effect.gen(function* () {
              return yield* Bunny.Website.TanStackStart("Web", { rootDir });
            }).pipe(Alchemy.remote()),
          ),
          destroy: stack.destroy(),
          home: "TANSTACK_AWS_PAGE_MARKER",
        });
      }),
    { timeout: 120_000 },
  );
});
