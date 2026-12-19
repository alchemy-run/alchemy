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

const fixtureDir = pathe.resolve(import.meta.dirname, "../../AWS/Website/fixtures/solidstart-app");
const fixtureEntries = [".gitignore", "package.json", "vite.config.ts", "src", "public"];

const clone = (prefix: string) =>
  cloneFixture(fixtureDir, { prefix, tempRoot, entries: fixtureEntries });

/**
 * SolidStart's dev server answers a rendered page with the body
 * `[object Object]` when its host process is Bun (an upstream `srvx` gap;
 * see `test/AWS/Website/SolidStart.local.test.ts`), and `alchemy dev` hosts
 * local providers in a Bun sidecar. Without this flag the test checks what
 * the provider owns: the server starts, answers, and stops.
 */
const runDevSsr = process.env.ALCHEMY_TEST_SOLIDSTART_DEV_SSR === "1";

describe("Bunny.Website.SolidStart local", { tags: localTags }, () => {
  test.provider(
    "alchemy dev runs the framework's own dev server with no bunny.net resources",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const rootDir = yield* clone("alchemy-solidstart-app-bunny-local-");
        yield* devServerLifecycle({
          deploy: stack.deploy(
            Effect.gen(function* () {
              return yield* Bunny.Website.SolidStart("Web", { rootDir });
            }),
          ),
          destroy: stack.destroy(),
          rootDir,
          home: "SOLIDSTART_AWS_PAGE_MARKER",
          edit: runDevSsr
            ? {
                file: "src/routes/api/hello.ts",
                from: "SOLIDSTART_AWS_API_MARKER",
                to: "SOLIDSTART_AWS_API_MARKER_V2",
                path: "/api/hello?echo=dev",
              }
            : undefined,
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

        const rootDir = yield* clone("alchemy-solidstart-app-bunny-remote-");
        yield* remoteLifecycle({
          deploy: stack.deploy(
            Effect.gen(function* () {
              return yield* Bunny.Website.SolidStart("Web", { rootDir });
            }).pipe(Alchemy.remote()),
          ),
          destroy: stack.destroy(),
          home: "SOLIDSTART_AWS_PAGE_MARKER",
        });
      }),
    { timeout: 120_000 },
  );
});
