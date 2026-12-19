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

describe("Bunny.Website.ReactRouter local", { tags: localTags }, () => {
  test.provider(
    "alchemy dev runs React Router's own dev server with no bunny.net resources",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const rootDir = yield* cloneFixture(fixtureDir, {
          prefix: "alchemy-react-router-bunny-local-",
          tempRoot,
          entries: fixtureEntries,
        });
        yield* devSiteLifecycle({
          deploy: stack.deploy(
            Effect.gen(function* () {
              return yield* Bunny.Website.ReactRouter("Web", {
                rootDir,
                env: { REACT_ROUTER_ENV_MARKER: "bunny-dev-env" },
              });
            }),
          ),
          destroy: stack.destroy(),
          pages: [
            { path: "/", marker: "REACT_ROUTER_AWS_PAGE_MARKER" },
            // `env` reaches the dev server's process env.
            { path: "/", marker: "env:bunny-dev-env" },
            { path: "/api/hello?echo=dev", marker: "REACT_ROUTER_AWS_API_MARKER:dev" },
          ],
        });
      }),
    { timeout: 120_000 },
  );
});
