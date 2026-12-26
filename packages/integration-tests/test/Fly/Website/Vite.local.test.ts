import * as Fly from "@alchemy.run/fly";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as pathe from "pathe";
import { cloneFixture } from "../../Cloudflare/Utils/Fixture.ts";
import { expectUrlContains } from "../../Cloudflare/Utils/Http.ts";

const { test } = Test.make({ providers: Fly.providers(), dev: true });

const fixtureDir = pathe.resolve(import.meta.dirname, "../../Cloudflare/Website/vite-spa-fixture");
const tempRoot = pathe.resolve(import.meta.dirname, "../../../.tmp");
const fixtureEntries = ["index.html", "package.json", "src"];

describe(
  "Fly.Website.Vite local",
  { tags: ["provider:fly", "provider:fly:website", "local"] },
  () => {
    test.provider(
      "dev runs Vite's own dev server with no cloud resources",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const rootDir = yield* cloneFixture(fixtureDir, {
            prefix: "alchemy-vite-fly-local-",
            tempRoot,
            entries: fixtureEntries,
          });

          const deployed = yield* stack.deploy(
            Effect.gen(function* () {
              const site = yield* Fly.Website.Vite("ViteSite", {
                rootDir,
              });
              return { site };
            }),
          );

          const url = deployed.site.url;
          expect(url).toMatch(/^http:\/\/localhost:\d+\/?$/);
          expect(deployed.site.service).toBeUndefined();
          expect(deployed.site.app).toBeUndefined();
          expect(deployed.site.ip).toBeUndefined();

          yield* expectUrlContains(`${url}/`, "Vite SPA fixture", {
            timeout: "90 seconds",
            label: "dev index page",
          });

          yield* stack.destroy();
        }),
      { timeout: 120_000 },
    );

    test.provider(
      "forwards assets.notFoundHandling and assets.htmlHandling to Website.Server",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const plan404 = yield* stack.plan(
            Effect.gen(function* () {
              return yield* Fly.Website.Vite("Docs", {
                rootDir: fixtureDir,
                assets: {
                  notFoundHandling: "404-page",
                  htmlHandling: "drop-trailing-slash",
                },
              });
            }),
          );
          const node404 = plan404.resources["Docs/Build"];
          expect(node404?.action).toBe("create");
          const options404 =
            node404 !== undefined && "props" in node404
              ? (
                  node404.props as {
                    options?: { notFoundHandling?: string; htmlHandling?: string };
                  }
                ).options
              : undefined;
          expect(options404?.notFoundHandling).toBe("404-page");
          expect(options404?.htmlHandling).toBe("drop-trailing-slash");

          const planNone = yield* stack.plan(
            Effect.gen(function* () {
              return yield* Fly.Website.Vite("Plain", {
                rootDir: fixtureDir,
                assets: { notFoundHandling: "none" },
              });
            }),
          );
          const nodeNone = planNone.resources["Plain/Build"];
          expect(nodeNone?.action).toBe("create");
          const optionsNone =
            nodeNone !== undefined && "props" in nodeNone
              ? (nodeNone.props as { options?: { notFoundHandling?: string } }).options
              : undefined;
          expect(optionsNone?.notFoundHandling).toBe("none");

          const planDefault = yield* stack.plan(
            Effect.gen(function* () {
              return yield* Fly.Website.Vite("Spa", { rootDir: fixtureDir });
            }),
          );
          const nodeDefault = planDefault.resources["Spa/Build"];
          expect(nodeDefault?.action).toBe("create");
          const optionsDefault =
            nodeDefault !== undefined && "props" in nodeDefault
              ? (nodeDefault.props as { options?: { notFoundHandling?: string } }).options
              : undefined;
          expect(optionsDefault?.notFoundHandling).toBe("spa");
        }),
      { timeout: 60_000 },
    );
  },
);
