import * as Fly from "@alchemy.run/fly";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as pathe from "pathe";
import { cloneFixture } from "../../Cloudflare/Utils/Fixture.ts";
import { expectUrlContains } from "../../Cloudflare/Utils/Http.ts";

const { test } = Test.make({ providers: Fly.providers(), dev: true });

const fixtureDir = pathe.resolve(import.meta.dirname, "../../AWS/Website/fixtures/astro-app");
const tempRoot = pathe.resolve(import.meta.dirname, "../../../.tmp");
const fixtureEntries = [".gitignore", "package.json", "astro.config.mjs", "src", "public"];

describe(
  "Fly.Website.Astro local",
  { tags: ["provider:fly", "provider:fly:website", "local"] },
  () => {
    test.provider(
      "dev runs the framework server with no cloud resources",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const rootDir = yield* cloneFixture(fixtureDir, {
            prefix: "alchemy-astro-fly-local-",
            tempRoot,
            entries: fixtureEntries,
          });

          const deployed = yield* stack.deploy(
            Effect.gen(function* () {
              const site = yield* Fly.Website.Astro("Web", { rootDir });
              return { site };
            }),
          );

          const url = deployed.site.url;
          expect(url).toMatch(/^http:\/\/(localhost|127\.0\.0\.1):\d+\/?$/);
          expect(deployed.site.service).toBeUndefined();
          expect(deployed.site.app).toBeUndefined();
          expect(deployed.site.ip).toBeUndefined();

          yield* expectUrlContains(`${url}/`, "ASTRO_AWS_PAGE_MARKER", {
            timeout: "90 seconds",
            label: "dev home page",
          });
          yield* expectUrlContains(`${url}/api/hello?echo=dev`, "ASTRO_AWS_API_MARKER", {
            label: "api route (dev)",
          });

          yield* stack.destroy();
        }),
      { timeout: 120_000 },
    );

    test.provider(
      "forwards assets.notFoundHandling and assets.htmlHandling through targetConfig",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const plan = yield* stack.plan(
            Effect.gen(function* () {
              return yield* Fly.Website.Astro("Docs", {
                rootDir: fixtureDir,
                astro: { output: "static" },
                assets: {
                  notFoundHandling: "404-page",
                  htmlHandling: "drop-trailing-slash",
                },
              });
            }),
          );
          const node = plan.resources["Docs/Build"];
          expect(node?.action).toBe("create");
          const options =
            node !== undefined && "props" in node
              ? (
                  node.props as {
                    options?: {
                      targetConfig?: { notFoundHandling?: string; htmlHandling?: string };
                    };
                  }
                ).options
              : undefined;
          expect(options?.targetConfig).toEqual({
            notFoundHandling: "404-page",
            htmlHandling: "drop-trailing-slash",
          });
        }),
      { timeout: 60_000 },
    );
  },
);
